# reminder-server

A tiny Node server that sends **Web Push** notifications, so updates arrive on your phone
even when the page is closed or swiped away. Nothing is installed from an app store.

It now does two things:

| Path | What it is |
|---|---|
| `/sports.html` | **Live Scores**, real-time cricket, football & F1 updates as notifications |
| `/` | Penalty Kings (the game) |
| `/health` | status check |

## Live cricket, football & F1 updates

Open `https://<your-app>.onrender.com/sports.html`, pick the leagues (and optionally the
exact teams) you care about, choose which moments should buzz, and tap **Turn on live
updates**. You can then close the page.

**On iPhone/iPad you must add the page to your Home Screen first** (Share → Add to Home
Screen), then open it from that icon and turn updates on. iOS only allows web push for
home-screen pages. It's a shortcut of a few KB, not an app download. Requires iOS 16.4+.
On Android/desktop Chrome, Edge or Firefox it works straight from the browser tab.

Notifications arrive with the page closed, swiped away or force-quit: the browser's push
service wakes the service worker, not the page.

If the push service ever retires a subscription, the worker re-registers **itself** and
re-posts it to the server, with no page open to ask. The page hands the worker its user id
when it subscribes (kept in a Cache entry, since a worker cannot read localStorage) so it
can do that alone. Without this, a retired subscription would go unnoticed until the next
time you happened to open the app, and alerts would quietly stop in the meantime.

The page also says, at the top of the Scores tab, whenever alerts are **not** actually
arriving, and why: off, blocked in phone settings, or iOS needing the Home Screen first.

### What gets pushed

**Football**

| Moment | Example notification |
|---|---|
| Goal | `⚽ Goal! CRY 0 – 2 LIV` · *Florian Wirtz 54' (assist: Bradley Barcola)* |
| Penalty / own goal | `⚽ Penalty! CRY 1 – 3 LIV` |
| Red card | `🟥 Red card, Ronald Araujo` · *Liverpool 71'* |
| Substitution | `🔄 Crystal Palace 60'` · *Darío Osorio replaces Quinten Timber* |
| Kick-off | `🔴 Kick-off: LIV @ CRY` |
| Half-time / restarts | `⏸ Halftime: CRY 0 – 1 LIV` |
| Full time | `🏁 Full time: CRY 1 – 3 LIV` |
| Yellow card | off by default, there are a lot of them |
| Missed penalty, VAR call | `⚠️ Penalty - Saved 63'` |

**Cricket**

| Moment | Example notification |
|---|---|
| Wicket | `🏏 WICKET, Hugo Burdon 70 (148)` · *QLD 138/3 · Riley Meredith* |
| Batter 50 / 100 / 150 / 200 | `💯 HUNDRED, Jack Clayton` · *104 off 142 (12x4, 1x6)* |
| Team total past each 50 | `🏏 QLD past 150` |
| Bowling haul (3/5/7/10) | `🎯 Riley Meredith, 5 wickets` |
| First ball | `🔴 Play underway: QLD v TAS` |
| Innings break | `🏏 2nd innings: TAS 0/0` |
| Result | `🏁 QLD 348 & 19/0 | TAS 133 & 233` · *Queensland won by 10 wickets* |
| Fours & sixes | off by default, a T20 would buzz 30 times |

**Formula 1**

A Grand Prix weekend is five sessions (FP1–FP3, Qualifying, Race) and each is tracked
separately, so you can take the race and ignore practice.

| Moment | Example notification |
|---|---|
| Session start | `🏁 Heineken Las Vegas GP · Race underway` |
| Lead change | `🔴 New leader: Lando Norris` · *lap 24* |
| Your drivers' positions | `⬇️ M. Verstappen P3` · *was P1 · lap 24* |
| Result | `🏆 Lando Norris wins` · *1. L. Norris 2. M. Verstappen 3. I. Hadjar* |
| Qualifying / practice | `🏆 … takes pole`, `⏱️ … fastest in FP1` (practice off by default) |

Position alerts only fire for drivers you pick, all 20 moving around would be unusable.

Every moment is a separate switch on the page, so you can keep goals and wickets and drop
the rest. There is also an optional score summary every 5–60 minutes while your matches
are live.

**One match, one notification.** When several things happen inside one poll, the most
important leads (a goal outranks a substitution) and the rest follow as extra lines in
the same banner, so a busy minute is one buzz rather than five. Updates for the same
match reuse one notification slot, so the lock screen shows the current state instead of
a stack of stale scores. Any alert whose headline has no score in it gets the score as
its first body line, so a red card still tells you who is winning.

**A tap lands on the match, not the app.** Every notification carries the match and the
tab its alert came from — the timeline for a goal, the commentary for a ball, the
scorecard for a hundred — and opens straight there. If the app is already running it
jumps in place rather than reloading, and the link is stripped from the address bar so
reopening the app later does not reopen the match. A notification you open the next
morning still works: the match has left the board by then, so the page asks the server
for it by id and opens it anyway.

**The Home Screen icon carries a badge** while you are away, counted in the service
worker and cleared the moment you open or focus the app. iOS 16.4 and up show it; other
browsers ignore it silently.

**Delivery is prioritised, not just sent.** Goals, wickets, red cards, kick-offs, lead
changes and results go out with RFC 8030 `Urgency: high`, which is what gets a sleeping
phone woken promptly; everything else is `normal`. Each carries a TTL — fifteen minutes
for live moments, an hour for a result — because a goal that arrives an hour late is
worse than one that never arrives. Each also carries a `Topic` keyed to the match, so if
the push service has an older update for that match still queued, it replaces it rather
than delivering both. Yellow cards, boundaries, substitutions and driver positions are
delivered `silent`: they appear, they do not buzz.

**Quiet hours.** An overnight pause, set in whole hours on the Alerts tab. The server
decides it, from an offset the page keeps up to date, so it holds with the app shut. What
happens while it is quiet is skipped rather than saved up, and the Alerts header says
`quiet until 7am` while it is running rather than claiming updates are on. With no
offset recorded, nothing is ever silenced — a server that does not know what time it is
where you are should not guess.

### Following teams (the main way in)

Search a team and you get **its matches wherever they are**, a bilateral tour, a World Cup,
a franchise league, without knowing which competition they sit in.

This works because the fixed league list can never cover cricket: every tour
("India tour of New Zealand 2026/27"), A-team series and women's competition gets its own
ESPN id as it is created. `backend/discover.js` reads ESPN's scoreboard *header* feed for a
two-week window instead, which lists every competition with matches in it, and the poller
tracks whichever series currently holds a followed team's match.

The team directory is built from that same sweep, so it fills out as teams appear, national
sides are listed first. Competition-following still exists for "every match in the IPL", and
the browse drawer lists the tours and series running right now.

### What you follow

Two things, and only two: **teams** and **tournaments**.

- A **team** brings its matches wherever they are, so you never have to know which
  competition a tour or a World Cup sits in.
- A **tournament** brings every match in it. Formula 1 is followed this way.
- Both show as a chip with a ✕ to drop it, on the **Following** tab. Series running right
  now are listed there with their live match counts, then the fixed catalogue, then a box
  for any other ESPN competition id.
- Tapping a tournament chip opens **who may interrupt you**. By default every match in
  that competition alerts you; pick teams inside it and only those do. The rest stay on
  your board, live and up to date, with a struck-through bell on the row — so a
  tournament can be something you watch without being something that buzzes. Being on
  the board and being allowed to alert are two separate questions in the server, which
  is what makes that possible: a muted match still keeps its league polled, because a
  score you can see has to be a score that is current.
- Picking **F1 drivers** is on the Alerts tab, because position alerts are per driver.
- Moment switches are per sport, and a sport's switches only appear once you follow
  something in it.
- Choices are kept in the browser as well as on the server, so they survive a reload even
  before notifications are switched on.

### Size on the phone

An iPhone fetches about **70 KB**: one HTML file (29 KB gzipped), a 5.8 KB service
worker, a manifest, and a single 35 KB icon. The icon set on disk is larger — four PNGs
of 35, 38, 165 and 224 KB, at 180, 192 and 512 px plus an Android maskable variant — but
a device only ever asks for the size it needs, so the rest never crosses the wire. The
artwork is a photographic gradient: quantising it to a 256-colour palette halves every
file, but it dithers the navy and loses the glow under the pill, so it stays full
colour. There is no app store download, no framework and no bundle. The service worker
deliberately caches nothing, so it never grows and never serves you a stale page.
Adding it to the Home Screen stores a shortcut, not an application.

### How "real time" works

Two tiers of data from [ESPN's public feed](https://site.api.espn.com) (no API key):

1. **Scoreboard**: one request per league, who is playing, the score, and the
   scheduled → live → finished transitions.
2. **Detail feed**: one request per *live* match, football `keyEvents` (scorers, cards,
   subs) and cricket ball-by-ball (wickets, every batter's running total, bowler figures).
   F1 reads its timing from a third feed, the core API, a request per car.

Polling runs **every 20 seconds while a followed match is live** and drops to every 3
minutes when nothing is on, so an idle day costs almost nothing. End to end you should see
a goal or wicket within roughly 20–60 seconds of it happening, ESPN's own feed adds a few
seconds of its own.

If a detail request fails the scoreboard still produces goal and wicket alerts by itself,
so a hiccup degrades the detail rather than going silent. On first contact with a match
the feeds are only recorded as a baseline, never announced, restarting the server or
following a match at half-time will not replay what already happened.

### Leagues

Football: Premier League, LaLiga, Serie A, Bundesliga, Ligue 1, Eredivisie, Primeira Liga,
Championship, FA Cup, Carabao Cup, Champions/Europa/Conference League, Nations League,
FIFA World Cup + UEFA qualifying, AFCON, Indian Super League, MLS, Liga MX.

Cricket: IPL, ICC Cricket World Cup, Champions Trophy, Big Bash, Sheffield Shield,
Ranji Trophy, County Championship, T20 Blast.

Motorsport: Formula 1.

Beyond that fixed list, every cricket and football competition ESPN currently runs is
discovered automatically, roughly 28 cricket competitions on a normal day, most of them
bilateral tours and domestic series.

No NBA, NFL, NHL or MLB, deliberate. Any other ESPN cricket, football or racing
competition can be added in the page's **Other ESPN league** box using the id from its
scoreboard URL, e.g. `cricket/8082` or `soccer/bra.1`.

### HTTP API

```
GET  /sports/leagues                     league catalogue + alert kinds
GET  /sports/search-teams?sport=&q=      team directory search (any competition)
GET  /sports/series?sport=               competitions with matches in the next 2 weeks
GET  /sports/my-board?userId=            every match the subscriber follows
GET  /sports/teams?league=soccer/eng.1   team list for picking favourites
GET  /sports/live?leagues=a,b            current matches (cached ~20s)
GET  /sports/match?league=&id=           one match plus its detail feed
GET  /sports/standings?league=           league table / championship (cached 5 min)
GET  /sports/validate?league=cricket/123 check a custom league id
POST /sports/subscribe   {userId, subscription, prefs}
GET  /sports/prefs?userId=...
POST /sports/prefs       {userId, prefs}
POST /sports/unsubscribe {userId}
POST /sports/test        {userId}        send yourself a test notification
POST /sports/poll-now                   force a poll cycle
```

`prefs` is `{ leagues: [...], follow: { cricket: [teamId], football: [teamId] },
matches: [{ id, league, at }], teams: { 'racing/f1': [driverId] },
teamMode: { 'racing/f1': 'only' }, football: {...}, cricket: {...}, f1: {...},
digestMinutes, hideScores, quiet: { on, from, to }, tz }`. `quiet` is in whole local
hours and `tz` is what `getTimezoneOffset()` reports, refreshed by the page on every
load so travel and daylight saving take care of themselves. `follow` is competition-agnostic: those teams are tracked
wherever they play. `matches` is a one-off follow of a single match — it carries its
league so the poller knows which scoreboard to ask, it outranks every other filter, and
the server drops an entry after seven days in case a client never cleans up (the page
clears its own two hours after full time). `teams`/`teamMode` are the per-competition
alert shortlist: `teams[league]` holds the ids and `teamMode[league]` is `only` or
`except`. They never remove a match from `/sports/my-board` — that is `onBoard()` — they
only decide what `notifies()` lets through to a push.

`/sports/match` returns, for football, `{ event, timeline, lineups, stats, form }`:
ESPN key events with the clock, both XIs with their formation and who came on or off,
ten team stats, and each side's last five results plus the head-to-head. For cricket it
returns `{ event, balls, card }`: the last 30 balls newest first, and a scorecard built
from ESPN's match cards — batting (runs, balls, fours, sixes, dismissal, strike rate) and
bowling (overs, maidens, runs, wickets, economy) per innings, with run rate, the
partnerships, and the projected or required rate while an innings is live. One `/summary`
call feeds all of that.

For F1 it returns `{ event, f1 }`. The site API has no `/summary` for motorsport at all,
which is why a session used to be a bare list of names in finishing order. The detail is
on ESPN's *core* API instead, and only one car at a time: a list of the competitors, then
each car's statistics behind its own `$ref`. So `/sports/match` fans out — eight requests
in flight at once, about 300 ms for a 22-car grid — and returns the gap, the total time,
the laps, the pit stops, the fastest lap and the points for a race, Q1/Q2/Q3 for
qualifying, and the best lap for practice, each row keyed by the competitor id the
scoreboard already carries so the two join without guessing. A finished session is cached
for ten minutes and a live one for twenty seconds, because that grid is 23 requests.

Classifying the back of the field takes one more call, and only for the cars that need
it. ESPN's `behindLaps` is set both for a car still circulating a lap down and for one
that stopped on lap three, so it cannot tell a lapped runner from a retirement; only the
competitor's status can. That status is fetched just for the cars off the lead lap —
often none — which is how P18 shows "+1 lap" and P20 shows "OUT, lap 36".

A match only sits on its league's scoreboard for about a day, but the summary outlives it,
and it carries the same header the scoreboard would have given. So when an id is not on
the board, the event is rebuilt from that header instead of 404ing, and last night's
result still opens with its line-ups, its stats and its scorecard intact. Only F1 cannot
do this: ESPN publishes no summary endpoint for it at all, so a session that has rolled
off the board is genuinely gone. The two feeds spell a crest differently — `logo` on the
scoreboard, `logos[]` on the summary — and both are read, or a rebuilt match would lose
its badges.

Innings come from the scoreboard's linescores rather than from the match cards, because
ESPN ships cards only for the innings it considers current; an innings with no card still
gets its summary line. The cards themselves are matched on their type: ESPN sends three
per innings — batting, bowling and partnerships — and the third has to be recognised
rather than assumed, because a partnership card read as a batting card replaces the
scorecard with blank rows. ESPN's own quirks are smoothed over on the way out: `possessionPct`
arrives as `52.5` but `passPct` as `0.8`, pass accuracy is recomputed from the raw pass
counts, and `48.3` overs means 48 overs and 3 balls, not 48.3.

Three ESPN bases are in play, and which one holds what is not guessable: the scoreboards
and summaries on `site.api.espn.com/apis/site/v2`, the standings on
`site.api.espn.com/apis/v2`, and everything F1 beyond the running order on
`sports.core.api.espn.com/v2`.

`/sports/standings` works for all three sports off the `apis/v2` base. It returns every
group, so Formula 1 gives both the drivers' and the constructors' championships, and the
stat names are
normalised across sports (football says `wins`, cricket says `matchesWon`, F1 says
`championshipPts`).
Each sport block holds one boolean per moment; the F1 block also holds one per session
type (`race`, `sprint`, `qualifying`, `practice`). Older flat `events` prefs, and leagues
from sports no longer covered, are migrated away automatically.

### Look and feel

Built to native iOS conventions, because it lives on a Home Screen: the system font stack
(SF on Apple hardware), a large title under a blurred sticky header, a sliding segmented
control for the sport, grouped inset cards, iOS switches, a fixed bottom tab bar
(Scores / Following / Alerts) and a slide-up detail sheet. Safe-area insets are respected
on every edge, so nothing sits under the notch or the home indicator.

**Dark by default.** Light and dark both use Apple's system palette and are defined as
complete token sets, so neither is an inversion of the other. The Alerts tab can switch to
Light, or to Automatic to follow the phone. The status bar and the installed app's splash
follow whichever is active.

Real crests everywhere ESPN publishes them: both sides of every match row, the detail
header, each line of the football timeline, the cricket innings rows, the team search and
the followed-team chips. F1 rows and driver chips carry the driver's national flag.

The board paints immediately from the last cached response and then refreshes, so opening
the app never shows a blank screen. A score that changes while you are looking flashes its
row, and a goal, a wicket or a new race leader also raises a small banner above the tab
bar. Everything else stays quiet, because a cricket score ticks over on nearly every ball.

Tapping any match opens its detail sheet. The score and the tab bar stay pinned while the
content scrolls, in the usual iOS way:

- **Football** — Timeline, Line-ups, Stats, Table. Line-ups draw both teams on a pitch
  from ESPN's formation and shirt numbers, with arrows on whoever came on or went off and
  the benches underneath. Stats are paired bars growing out from the centre. Before
  kick-off the first tab is Preview instead: five-match form as W/D/L chips and the
  head-to-head.
- **Cricket** — Scorecard, Commentary, Table. The scorecard is the full thing, batting,
  bowling and the partnerships that built the innings, newest innings first, with the
  chase line ("Need 16 from 9 balls, at 10.67 an over") while it is live. Commentary opens with an over-by-over momentum chart, read
  off the running total so byes and wides count the way the scoreboard counts them, with
  wickets marked in red.
- **Formula 1** — Classification and Championship (drivers and constructors).
  Classification is a full timing screen: team colour, car number and constructor, the
  gap to the leader, pit stops and points after a race, all three qualifying runs with
  the one that counted picked out, and the session's fastest lap in the usual purple.
  Retirements show the lap they stopped on.

A live match refreshes its sheet every 20 seconds, keeping your place and your tab, and
the board hands the sheet each new score as it arrives rather than making it wait for
its own turn. Whether to poll at all is re-decided every time the match changes, not
once when the sheet opens, so a match you open ten minutes before kick-off follows the
whole game instead of sitting at the teamsheet. Coming back from the lock screen
refreshes whatever is on screen, because background timers are throttled or stopped.

**Alert me about this match.** The bell in the sheet's header follows one match on its
own, whatever else you follow — a final you care about on a channel you otherwise ignore.
Followed matches carry a small bell on their row, and the follow clears itself a couple of
hours after full time.

**Spoiler-free mode**, on the Alerts tab, blurs every score, result and commentary line
until you tap the row. One tap reveals, the next opens. What you revealed is forgotten the
moment you reopen the app, which is the point of it.

**The gestures are the iOS ones.** Pull down on the board to refresh, with a rubber-banded
spinner that spins while it loads. Swipe left or right to move through the sport filter.
Tap the tab you are already on to scroll back to the top.

**Type scales with the phone.** iOS exposes Dynamic Type to the web only through the
`-apple-system-body` font, so the page measures it once at boot and scales the reading
sizes by what it reports, clamped so a large setting cannot collapse a row. Browsers that
do not know the keyword are left exactly as designed. Pinch-zoom is no longer blocked.
The launch background is painted from your saved theme before the stylesheet arrives, so
opening from the Home Screen never flashes white.

## Deploying

`render.yaml` deploys the backend as a free Render web service (`npm install`,
`node server.js`). It serves the `frontend/` folder too, so the page and the push server
share one origin.

**You should not have to do anything here.** `render.yaml` declares a `VAPID_SEED` that
Render generates once and keeps across deploys, and the server derives its VAPID pair from
that seed, so the pair is identical on every boot and phones stay subscribed. Blueprint
changes apply when Render next syncs `render.yaml`; `GET /health` reports `vapidKeys` so
you can see which source is in play:

| `vapidKeys` | Meaning |
|---|---|
| `seed` | Derived from `VAPID_SEED`. Survives redeploys. This is the normal case. |
| `env` | An explicit pair you set by hand. Survives redeploys, and wins over the seed. |
| `disk` | Read from `backend/.vapid`, which the free tier wipes. Phones re-subscribe on next open. |
| `generated` | A fresh pair, printed in the logs with a warning. Dies on the next redeploy. |

To pin a pair by hand instead, set both and they take precedence:

```
VAPID_PUBLIC_KEY          = ...
VAPID_PRIVATE_KEY         = ...
SPORTS_LIVE_POLL_SECONDS  = 20    # optional: cadence while a match is live
SPORTS_IDLE_POLL_SECONDS  = 180   # optional: cadence when nothing is on
```

A malformed pair does not take the service down: it is logged, and the seed or a generated
pair is used instead, with `vapidKeys` saying so.

A subscription is bound to the key it was made with, so if the pair ever does change, the
page notices — it compares the server's public key against the one its subscription holds
and re-subscribes when they differ, repairing itself the next time you open the app.

### Free-tier caveats

- **Sleeping:** a free Render service spins down when idle, and a sleeping server polls
  nothing. The built-in self-ping (every 10 min via `RENDER_EXTERNAL_URL`) keeps it awake.
- **Disk is wiped on redeploy**, which clears `backend/.data` (subscriptions, match
  snapshots and feed cursors). The page re-registers your subscription every time you open it, so open it
  once after a deploy. For set-and-forget durability, move `store` to a managed database.
- After a restart the first poll of each league only records a baseline, so you never get
  a burst of stale "goals" for matches that finished hours ago.

## Reminders (original feature)

The reminder endpoints are unchanged: `POST /subscribe`, `POST /sync`,
`POST /acknowledge`, `POST /snooze`, `DELETE /reminder/:id`. Due reminders re-push every
2 minutes until acknowledged, for up to an hour.
