# reminder-server

A tiny Node server that sends **Web Push** notifications, so updates arrive on your phone
even when the page is closed or swiped away. Nothing is installed from an app store.

It now does three things:

| Path | What it is |
|---|---|
| `/sports.html` | **Live Scores**, real-time cricket & football updates as notifications |
| `/news/` | **News**, the day's five biggest stories, and alerts that carry them |
| `/` | Penalty Kings (the game) |
| `/health` | status check |

---

## Live cricket & football updates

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

Every notification is built the same way, because a lock screen gives you a bold
line and two or three quiet ones and nothing else — no crest to recognise, no
league column, no second row to work an abbreviation out from.

```
Goal · Arsenal 2–1 Chelsea             ← what happened and the score
67′ Bukayo Saka (Arsenal)              ← when and who
Assist Declan Rice                     ← the one detail worth having
Premier League                         ← where
```

The rules behind that:

- **The title says what happened and the score.** One glance is enough, and no
  emoji is needed to explain it.
- **Each fact appears exactly once.** The teams are in the title, so no line
  underneath repeats them.
- **The body is one fact to a line**, four at most, and it ends with the
  competition or the other side.
- **Typography.** A score is set with an en dash (`0–2`, not `0-2`), a minute with
  a prime (`54′`), and a player's side in brackets after their name.
- **One buzz per match per cycle.** Everything else that happened in the same
  poll goes in the body underneath.
- **Every line fits on one row.** See below.

#### Before it starts

Fifteen minutes before the first ball there is a reminder, with no score in it
because there is nothing to score yet:

```
In 15 min · Everton v Fleetwood Town
Carabao Cup · Liverpool
```

It is the same three facts a native app puts on your lock screen as a live
card — the two sides, when it starts, which competition — which is as close as
a web app can get: the Dynamic Island and those persistent lock-screen cards are
Live Activities, and iOS only lets a native app with a widget extension create
one. There is no web API for it, in any browser on the phone.

The reminder has no switch of its own: it
belongs to whoever asked to hear about kick-off, so turning **Kick-off** off in
Alerts silences both. It goes out once per match — the poller sees a fixture
sitting in that window several times over — and it carries a short delivery
deadline, because a reminder that arrives after kick-off is worse than no
reminder. A kick-off ESPN has quietly let slip past does not produce one at all.

#### One row a line

A body line that wraps turns a tidy alert into a paragraph with one orphaned word
under it:

```
Sri Lanka 93/4
Wicket · Pavan Rathnayake 8 (7) · Nitish      ← one line, wrapped onto two
Kumar Reddy
India v Sri Lanka · Sri Lanka tour of India   ← and again
2026/27
```

Counting characters does not predict the wrap — `WW` is as wide as six `i`s — so
`width()` in `backend/sports.js` measures a string in ems against a table of
character widths, and `LINE` is the row: 19 ems. That number is from the phone,
not a guess. The alert above fitted 19.3 ems on its first row before breaking,
and the table is a stand-in for SF Pro, so the rest is margin.

Two things then keep every line inside it.

**Names give way before facts do.** An alert offers shorter wordings of itself,
longest first, and the first that fits wins — scorecard shorthand says more than
an ellipsis, because `P Rathnayake 8 (7)` names a batter and `Pavan Rathnay…`
names nobody. A wicket shortens the bowler to initials, then to a surname, and
only drops him if even that will not fit. A goal shortens the scorer and the
assister rather than giving either of them up. An alert that offers nothing
shorter is cut at a word boundary, which is the last resort, not the first.

**A tour is not named twice.** Cricket names a tour after the two sides playing
it, so `India v Sri Lanka · Sri Lanka tour of India 2026/27` is the same fact
twice and needs two rows to say it. `competition()` drops the competition when
every word of it is either a side's name or joining language (*tour*, *series*,
*of*). A name of its own has words the fixture does not, so Border-Gavaskar
Trophy, LaLiga and the Premier League all stay. The season goes either way:
during a live match nobody is wondering which year it is.

**A title is cut, not wrapped.** iOS never runs a title onto a second row, it
truncates it. So `titleLine()` drops the overs first, then shortens the longer
name, then the other: `Manchester United 2–1 Spurs` is tried before
`Man Utd 2–1 Spurs`. If what happened will not fit in front of that, it moves to
the first line of the body rather than turning the names into initials.

iOS prints **"from Live Scores"** under the title of every alert from a Home
Screen web app, taking the name from `sports-manifest.json`. No field in the push
payload removes or replaces it, which is why the title has to stand on its own.

**One shape for every alert**, so the eye learns where to look:

```
What happened · the score
who did it
the one detail worth having
who they are playing, or the competition
```

**Football**

| Moment | Title | Underneath |
|---|---|---|
| Line-ups, about an hour before | `Line-ups out · Arsenal v Chelsea` | *Arsenal 4-3-3* / *Chelsea 4-2-3-1* |
| 15 minutes before | `In 15 min · Arsenal v Chelsea` | *Premier League · London* |
| Kick-off | `Kick-off · Arsenal v Chelsea` | *Premier League* |
| Goal | `Goal · Arsenal 2–1 Chelsea` | *67′ Bukayo Saka (Arsenal)* / *Assist Declan Rice* / in a tie over two legs, *Arsenal lead 3–2 on aggregate* |
| Penalty, own goal | `Penalty goal · …`, `Own goal · …` | *80′ Martin Ødegaard (Arsenal)* |
| Red card | `Red card · Arsenal 2–1 Chelsea` | *62′ Gabriel Magalhães (Arsenal)* / *Arsenal down to 10 players* |
| Half-time | `Half-time · Arsenal 2–1 Chelsea` | *Saka 9′, 31′ · Palmer 33′* |
| Substitution | `Substitution · Arsenal 2–1 Chelsea` | *67′ Kai Havertz on* / *Gabriel Jesus off* |
| Full time | `Full time · Arsenal 2–1 Chelsea` | *Arsenal win 4–3 on aggregate* / *Saka 9′, 67′ · Palmer 33′* |
| Yellow card | `Yellow card · …` | off by default, there are a lot of them |

An own goal is the one case where the player gets no team in brackets: ESPN files
it under the side that *gained* by it, so naming that side after the player would
put them in the wrong shirt. Line-ups go only to who follows one of the two teams,
and scorers are listed only when they add up to the score.

**Cricket**

Every alert while a match is on says how many runs in how many overs, and in a chase how
many are needed from how many balls. Those two rows are kept whatever else happened. They come
from the ball that made the alert, so they always match the score in the title. With no ball to
read they come off the scoreboard, and only when it agrees with the title. In a Test it is *Lead by 120 runs*,
*Trail by 41 runs* or *120 needed to win*.

| Moment | Title | Underneath |
|---|---|---|
| Toss | `Toss · India v Sri Lanka` | *India won and bat first* |
| Wicket | `Wicket · Sri Lanka 93/4` | *Pavan Rathnayake 8 off 7 balls* / *Bowler Nitish Kumar Reddy* / *93/4 in 12.3 of 20 overs* / *99 needed from 45 balls*, or *v India* |
| Batter 50 / 100 / 150 … | `Fifty · Sri Lanka 93/4` | *Pavan Rathnayake 52 off 34 balls* / *5 fours, 2 sixes* / the same two rows |
| Bowling haul (3/5/7/10) | `5-wicket haul · Sri Lanka 93/4` | *Nitish Kumar Reddy 5/18 in 3.3 overs* / the same two rows |
| Team 50 / 100 / 150 … | `150 reached · Sri Lanka 151/5` | the same two rows / *v India* |
| The chase begins | `2nd innings · Sri Lanka 4/0` | *Target 192 from 20 overs* / the same two rows |
| Tight finish | `Tight finish · Sri Lanka 174/6` | *18 needed from 9 balls* / *174/6 in 18.3 of 20 overs* |
| Result | `India won by 30 runs` | *India 191/8 in 20 overs* / *Sri Lanka 161/7 in 20 overs* / *India win the series 3–0* / *Player of the match: Arshdeep Singh* |
| Fours & sixes | | off by default, a T20 would buzz 30 times |

A cricket title shows the side that is batting, because that is the score that just
moved, and the other side is named at the foot. A result is the one title without a
label: the result is the news. The series is counted from the results themselves
(`seriesAfter()` in `backend/series.js`), because ESPN's own note lags the match;
if any of them cannot be read, nothing is said about the series.

**The morning list.** Once a day, at 8am on the phone's own clock unless another
hour is picked, the next 24 hours of matches for the teams you follow. Nothing on,
nothing sent.
How yesterday went is a line under it. **The evening** one, at 9pm, says how today went and what
tomorrow holds, and on a Sunday the week gone and the week coming. Neither keeps a goal waiting: the
poller asks the AI, goes on with its scores, and sends the catch-up on a later round.

**Several matches at once.** Past six, the rest arrive as one summary —
`3 more matches`, with a line each.

**Each alert carries a crest.** The side the alert is about — whoever scored, whoever lost
the wicket, whoever's player was booked — is shown as the notification's icon, so a glance
at the lock screen says which match before a word is read. Moments that belong to no one
side, like full time or half-time, fall back to the app icon. ESPN names a side differently
across its own endpoints (the scoreboard says "Brighton & Hove Albion" where a key event
says "Brighton"), so the match is by id where the feed gives one and by name otherwise,
longest name first so "Manchester United" cannot be claimed by "Manchester City" through a
shared prefix. A crest is only used when it is served over https: iOS will not load a plain
http image into a notification, and a broken image is worse than the app icon.

### When something is wrong

Silence is the failure mode nobody notices: a quiet afternoon and a dead server look
identical from the outside, and a frozen score looks exactly like a current one. So the
server keeps score of itself, and `/health` says it plainly:

```json
"sports": {
  "live": 2, "keen": 1,
  "pollOkAgo": 7, "pollTriedAgo": 7, "pollError": null,
  "lastAlertAgo": 412, "sendFailures": 0, "sendError": null,
  "feedOk": true
}
```

`nothingToPoll` is the honest answer when no subscriber follows anything: there is nothing
to ask ESPN for, so the server is idle rather than broken and `feedOk` stays true.
Otherwise `feedOk` is false when no poll has succeeded for four cycles plus a minute — thirteen
minutes on an idle day, under a minute while a match you follow is live, because the
tolerance follows the cadence rather than being a fixed number. One league out of six
failing is ESPN being ESPN and is recorded in `pollError` without raising the flag; none
of them answering is a lost feed.

The board endpoint passes the two states worth interrupting someone over to the phone,
and the app says so above the scores: **"Scores may be out of date"** when the feed is
gone, **"Alerts are not arriving"** after three delivery failures in a row. A dead
subscription (404 or 410 from the push service) is not counted — that is a phone that
needs to reopen the app, not a broken server. Neither warning appears while the phone is
simply offline, because the header already says that and one problem deserves one
message.

### Recent alerts

A banner you swipe away is gone, and iOS clears Notification Centre on its own schedule, so
the app keeps its own record. Every alert the service worker shows is written into its
cache — newest first, the last 50 — and the **Alerts** tab lists them with the crest, what
it said and how long ago. Tapping one opens that match, even if it has since rolled off the
board, because the sheet can rebuild it from the match summary. **Clear** empties it.

It is written down *before* the banner is drawn, and the two do not depend on each other: a
browser that refuses the notification is exactly when having the record matters. The page
and the worker share one cache, so reading it back needs no message passing.

Every moment is a separate switch on the page, so you can keep goals and wickets and drop
the rest. There is also an optional score summary every 5–60 minutes while your matches
are live.

Notifications name teams in full. A board row can afford `ARS 4-1 BOU`, because it prints
both sides underneath with their crests; a lock screen has none of that, so it says
`Arsenal 4-1 AFC Bournemouth`. The two come from the same function, `scoreline(ev)`, with
the long form asked for explicitly.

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

**The Home Screen icon badge counts matches that are on**, not alerts you have not
read. A number meaning *something is being played* is worth a glance from across the
room; one meaning *you missed six notifications* only ever asks to be cleared. So opening
the app does not clear it — nothing does but the last match ending. Every push carries
the subscriber's live count so the worker can set it with the app shut, and an open page
sets it from the board it just drew, which is the better authority of the two. iOS 16.4
and up show it; other browsers ignore it silently.

**"Subscribed" means reachable, not known.** A record in `sportsSubs` can hold
someone's choices without holding a push subscription — which is what a redeploy on the
free tier leaves behind. The poller skips such a record, so nothing can ever be sent for
it. `/sports/prefs` and `my-board`'s `knowsYou` used to answer "yes, I know you" for one
all the same, which shut both of the paths that hand the subscription back: the app sat
showing *updates are on*, in permanent silence, and only an explicit tap on **Turn on
live updates** fixed it. Both now answer on `rec.subscription`, so the app repairs itself
on the next board it loads. `/health` reports `withPush`, `active` and `leaguesWatched`
so the three ways a server can go quiet are told apart at a glance.

**Saying hello cannot erase what you follow.** Re-registering sends the phone's whole
prefs object, and a phone that has lost its own copy sends empty lists — which used to
spread straight over a good record. The server then followed nothing, polled nothing and
went silent, and the phone could not put it back because it had nothing to put. An empty
list arriving at `/sports/subscribe` now leaves the stored one alone; emptying a list on
purpose goes through `/sports/prefs`, which still does exactly what it is told.

Two things catch it if it happens anyway. The app rebuilds its follows from the last
board it drew — those matches name the competitions they came from — so nobody has to
remember what they had picked. And following nothing now says so on the Alerts tab,
where every switch is beside the point until something is followed, instead of looking
exactly like working.

**Removing something makes it stay removed.** Two separate faults made a removal look
like it had not happened. The cross on a followed tournament had a 44pt reach laid over
the whole chip, and a pseudo-element is hit-tested as the thing it hangs off — so every
tap reported the chip, and the cross silently opened the tournament's team picker
instead of dropping it. Each half of that chip is now a real button with its own hit
area. The other fault outlived the page: saving is held back 450ms so three taps are one
request, and a home-screen app that is swiped away does not wait around, so the change
never reached the server and the next open merged the server's older copy back over the
phone's. The phone now keeps a flag saying it is carrying a change the server has not
acknowledged; while that flag is set, boot does not take the server's word — it sends
the phone's copy up instead — and going away flushes the pending save with a `keepalive`
request. Both faults have a test that fails against the version before the fix.

**No emoji, anywhere.** A column of them down the lock screen is the look of an app
shouting, and the crest beside the alert already says which sport and which club — a
picture of the thing itself rather than a cartoon of the category. The title is now the
scoreline and nothing else, which hands the emoji's width back to the names that were
being abbreviated.

**The minute leads the line.** "67′ Saka, assist D Rice" is how a person says it and how
a scoreboard writes it: when, then what. The feed appends the minute to the player
instead, which reads like a footnote and buries the one number that says how much of the
match is left. The move happens after the wording has been chosen, so it cannot change
what fits.

**A goal is the one moment that needs no naming.** The line above it is the score and the
score has just moved: a player named with a minute under a scoreline that reads 2–1
scored the goal, and saying *Goal* as well cost the row the assist needed. Nothing else
is safe to leave unsaid — a booking, a substitution, a wicket and an innings break all
look alike from a scoreline — and *Penalty* and *Own goal* say something extra about how
the goal came, so they stay too.

**A chase says what it needs.** 150/4 is a rout or a thriller depending on the target,
and no score can tell you which. ESPN files the sentence that can on the match status —
"Strikers require 9 runs" — and a cricket alert now carries it, in place of the
competition's row rather than in addition to it: the name of the tournament is the last
thing anyone reads, and a lock screen shows a row or two before it has to be opened.

**The feed writes HTML; the phone shows words.** ESPN serves its prose escaped —
"Mizoram won by an inns &amp;amp; 29 runs" — and both the app and a notification render
text, not markup, so the escape was what the reader actually saw. Feed prose is now
decoded where it enters the event.

**An alert says how far behind play it was.** Nothing here watches a match: it asks ESPN,
compares the answer with the last one, and anything that changed happened at some point
in between. So the gap since the previous answer is the honest worst case for how stale a
moment is when it is noticed, and the push service's own leg is added on top by the only
party that can measure it — the worker, at the moment the push lands. Each row on the
Alerts tab carries the total where it is worth saying (under five seconds is as live as
polling gets), and once there are a few, the panel says what is typical. "It felt slow"
cannot be argued with; "usually about 12s behind play" can.

**A sheet left open takes the score off a stream.** A timer of the sheet's own cannot
know when the server last asked ESPN anything, so two unaligned cadences stack up and a
goal can sit unseen on a screen somebody is looking at. While a sheet is open on a live
match the phone holds a `text/event-stream` instead, and every change the poller sees
goes down it as it is found — in the same shape the board sends, so the page has nothing
new to learn and the score rolls exactly as it does when the board brings it. A match
somebody is watching is also a match somebody cares about, so holding the stream open
pulls it into the fastest polling tier for as long as the sheet is up; `/health` reports
`streams`, which is therefore also the answer to "why is it asking every eight seconds".
The stream is the fast path and never the only one: the sheet's own refresh and the
board's hand-down both still run, because EventSource may be missing, the instance may be
waking, and a phone on a train drops connections for a living. A hidden tab lets go of it.

**The timeline is the whole match, not its highlights.** Cricket has had
ball-by-ball since the start; football had a list of goals and cards, which is a summary
of a match rather than an account of one. The same ESPN response carries the whole
commentary — about a hundred and forty lines for a league game, fouls and corners and
all — and each line names its own kind, so the two are shown as one list instead of two:
the ordinary minutes set quieter, the goals and cards keeping their icon, their crest and
their weight inside the run of play. A competition whose feed carries no commentary still
shows its key events exactly as before, and the sheet says a different thing for "not
carried here" than for "nothing has happened yet".

**What the feed does not have, the app does not invent.** There is no expected-goals
figure and no win probability in ESPN's free football feed, so there is no xG panel and
no win-probability curve. Neither is worth faking from shot counts.

**The off-box store is proven before it is switched on.** Setting
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` is the whole of the
configuration, and until someone sets them there is nothing to run the code against —
which means the first real test of it would be production, on the day a subscriber list
is riding on it. `test/upstash.test.js` answers in Upstash's REST shape from a local
server instead: a phone saved before a deploy is read back after one, the scratchpad is
not sent, an unchanged store costs no write, and a store that cannot be reached is
reported rather than being recorded as saved. Nothing in it reaches the network.

**Delivery is prioritised, not just sent.** Goals, wickets, red cards, kick-offs, lead
changes and results go out with RFC 8030 `Urgency: high`, which is what gets a sleeping
phone woken promptly; everything else is `normal`. Each carries a TTL — fifteen minutes
for live moments, an hour for a result — because a goal that arrives an hour late is
worse than one that never arrives. Each also carries a `Topic` keyed to the match, so if
the push service has an older update for that match still queued, it replaces it rather
than delivering both. Yellow cards, boundaries and substitutions are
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
- A **tournament** brings every match in it.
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
- Moment switches are per sport, and a sport's switches only appear once you follow
  something in it.
- Choices are kept in the browser as well as on the server, so they survive a reload even
  before notifications are switched on.
- **Move to a new install** on the Alerts tab prints a setup code. Deleting a Home Screen
  app on iOS takes its storage with it, user id included, and the id is what the server
  files your choices under — so without the code a reinstall starts from nothing even
  though the server still has everything. The code carries both: the id, so the server's
  copy is yours again, and the choices themselves, so a restore works even when the server
  has forgotten you. Paste it into the new install and the teams, tournaments, team
  filters, followed matches, moment switches, digest, quiet hours and spoiler setting all
  come back. It is not a backup of the subscription — that is minted by the browser for
  that install and cannot be moved — so the new install asks for notification permission
  once, and registers itself under the restored id.

### Size on the phone

An iPhone fetches about **42 KB**: one HTML file (35 KB over the wire, Brotli'd from
122 KB by Render), a 3.5 KB service worker, a manifest, and a single 2.6 KB icon. The
icon set on disk is four PNGs of 2.5, 2.7, 7.3 and 6.4 KB, at 180, 192 and 512 px plus
an Android maskable variant, but a device only ever asks for the size it needs, so the
rest never crosses the wire. There is no app store download, no framework and no
bundle. Adding it to the Home Screen stores a shortcut, not an application.

### Opening with no signal

The service worker keeps a copy of the shell — the page, the manifest and the two small
icons — so the app opens on the Tube, in a lift, or on a dead connection, and shows the
last scores it saw from `localStorage` with **Offline · last update 4:12 PM** in the
header instead of Safari's error page.

It is **network-first**, so this never costs you freshness: an online phone always fetches
the live page and the cache is only reached for when the network does not answer, with a
4-second deadline so one bar does not mean a minute of staring at nothing. Score, table
and subscription requests are never cached — a stale score is worse than no score.

### While you were away

Open the app after a few hours and a strip at the top says what moved on the matches you
had on screen last time: finals first, then score changes with the old score beside them,
then kick-offs. It appears only if the board you booted with was over twenty minutes old
and something actually changed, shows at most four lines, and can be dismissed. In
spoiler-free mode it names the fixtures without giving the scores away.

Its own heading lives in a `<header>`, and the page header's rules were written on the
bare element, so for a while the strip inherited them: a slab of status-bar padding as
empty space above the heading, full-bleed negative margins, and `position:sticky` at
`z-index:30`, which pinned the heading to the top of the screen and slid it over
"Hello Aditya" as soon as the page moved. The page header is now `.shell > header`, and
a browser check asserts the strip's heading starts at the top of its card and scrolls
with the page.

### The icon

The word SCORES on two lines, near-black on the app's lime, in the same Archivo bold and the
same tight spacing as the heading of the page. The launch screens in `frontend/launch/` are the
same word in lime on the page's own background, one for each size of iPhone; a phone fetches
only its own.

It is deliberately full-bleed, with no corner radius in the artwork: iOS masks the tile
with its own superellipse and no inset, so rounding drawn into the PNG gets masked
twice and leaves a pale halo at the corners. The Android maskable copy is the same mark
at 80%, so a launcher that crops to a circle does not clip it.

**iOS snapshots the icon when the app is added and never refreshes it.** A new icon only
appears by adding the app again. The two can sit side by side, so nothing is at risk: add the
new one from Safari, **Copy my setup** in the old one, **Paste my setup** in the new one, then
delete the old. The setup code carries the names of your teams as well as their numbers, since
a team between seasons is in no fixture that could say what it is called, and the calendar
keeps its address, which the server remembers for the id.

### How "real time" works

Two tiers of data from [ESPN's public feed](https://site.api.espn.com) (no API key):

1. **Scoreboard**: one request per league, who is playing, the score, and the
   scheduled → live → finished transitions.
2. **Detail feed**: one request per *live* match, football `keyEvents` (scorers, cards,
   subs) and cricket ball-by-ball (wickets, every batter's running total, bowler figures).

Polling has three speeds:

| What is on | How often | Why |
| --- | --- | --- |
| A match you follow by hand, or one of your teams | **8 s** | Somebody is watching this one |
| Any live match on a board, from a competition you follow | 20 s | Worth keeping current, not worth hurrying |
| Nothing live | 3 min | An idle day should cost almost nothing |

The fastest tier is deliberately narrow: following the Premier League puts thirty matches
on your board, and a Tuesday night fixture you have no stake in should not make the server
work twice as hard. End to end you should see a goal or wicket within roughly 10–30 seconds
of it happening on a match you follow; ESPN's own feed adds a few seconds of its own.
`SPORTS_KEEN_POLL_SECONDS`, `SPORTS_LIVE_POLL_SECONDS` and `SPORTS_IDLE_POLL_SECONDS`
override the three, with a 5-second floor so a typo cannot turn it into a hot loop.

If a detail request fails the scoreboard still produces goal and wicket alerts by itself,
so a hiccup degrades the detail rather than going silent. On first contact with a match
the feeds are only recorded as a baseline, never announced, restarting the server or
following a match at half-time will not replay what already happened.

### The Analysis tab

Asked for after the match itself, so the sheet never waits for it, and worked out in
`backend/analysis.js`:

- **Football.** ESPN's core feed (`sports.core.api.espn.com … /plays`) lists some 1,400
  moments a match, each with a place on the pitch. A goal is walked back through its side's
  touches to where they won the ball, which is what "Watch the move" plays. Pressure is
  shots (4), crosses and corners (2) and passes into the last fifth (1), smoothed over five
  minutes. The feed counts across the pitch **from the right**.
- **Cricket.** Each ball carries the innings as it stood. The run race is that, over by over.
  The chance of winning comes from `backend/winmodel.json`: runs still to come for every
  (balls left, wickets lost), its spread, and a small logistic fit on top, one set each for
  men's and women's T20s and one-dayers. Learned from ball-by-ball data by
  [Cricsheet](https://cricsheet.org). Trained on matches before July 2025 and asked about the
  788 after it, the method named the eventual winner on 78 to 83% of the balls of a chase and
  56 to 69% of a first innings. The file shipped is then fitted on all of them. Tests and
  shortened matches get no chance at all: it has never seen one.
- **Worth watching.** Out of ten, from goals, lead changes, late drama, comebacks and chances,
  or from how far a T20's chances travelled. Shown on a row from 8 up, and on every finished
  row while scores are hidden. The reasons never name a side or a number.
- **Listen** reads new commentary aloud with the phone's own voice while the match is open.

**Up to speed.** `backend/recap.js` says what happened yesterday, today and in the last seven days,
and what tomorrow and the rest of the week hold, for the teams and competitions a phone follows.
The scores are listed on the page already, so the words over them are only what the scores do not
say. `backend/meaning.js` counts those from a league's own results: what a result did to the table,
a run of form begun or ended, where a series stands, what winning the next match would change, and
when the two last met. With nothing to add, a part is its matches and no words. The AI is given
those points and no scores, and only phrases them: a clause that says more of a side than its
points do, or says it of the wrong side, and the points are shown as they are. An alert has no list
under it, so it says the results first. Table places need a league `backend/season.js` covers.
A day that could not be read leaves its part
out. A day runs from six in the morning, so a 1:30 am kick-off belongs to the evening before.
It is a card on the first page, closed until the next morning or evening by its cross, a page of
its own, and two alerts a day.

`backend/ai.js` writes **Catch me up** and answers **Ask about this match**. With no
`GROQ_API_KEY` the app writes the three lines itself and the question box is not shown. With
one, it sends the match's facts and the question, and nothing about the phone. Text that
contains a number or a scoreline the facts do not have is thrown away. The lines are asked for
when the tab is opened, apart from the charts, which do not wait for them. It stops at 90
requests a day, the last 30 kept for questions, only answers a subscribed phone, and `/health` says under `sports.ai` whether it is on,
when it last worked and the last error, never the key.

### Before a match

When nothing is being played, the top of the board is your next match, counting down. A
football match that has not started has who is favourite (the bookmakers' prices in ESPN's
match feed, with their cut taken out, as three percentages), each side's top scorer, where
they stand, and the last times they met. A cricket match has what each side did in the last
two weeks and the series it belongs to.

### Any other day

The row of days at the top goes from three days ago to a week ahead, and the calendar at its
end to any day two years back or one ahead. A day is every match there was: what you follow
first, everything else folded under it. `/sports/day?from=&to=` takes the phone's own midnight
and the next, because ESPN files matches by the day in New York, so a day in India is parts of
two of its days. A past day is kept six hours, one near today a minute.

### How a season may finish

The **Predictor** tab of a league gives each side's chance of winning it, of finishing in the
places that league rewards (read from its own table: four, five or two), and of going down.
Tap a coming result and the chances move. A match preview says what winning or losing that one
would do to both sides.

`backend/season.js` rates every side's attack and defence from this season's results, starting
from 85% of what last season said, and sends the ratings with every pairing not yet played;
the phone plays those out four thousand times. The constants were chosen on 2023-24 in eight
leagues and tried on 2024-25 and 2025-26 from a quarter, a half and three quarters of the way
in: of the sides given about 80% for the top four, 79% made it, and final points were out by
five on average. Level sides are separated by goal difference, which is not every league's rule.
Only those eight leagues are offered: the top divisions of England, Spain, Italy, Germany,
France, the Netherlands and Portugal, and the Championship.

The Big Bash and the IPL have one too, for the top two and the top four. One Twenty20 match is
close to a coin toss, so there the table and the matches left do most of the work and net run
rate only a little. Tried on eleven seasons of the two since 2021: of the sides given about 20%, 23% made
the top four; 41%, 40%; 79%, 86%. The tab is there while there are league matches to play.

### How a league got here

The same eight leagues have a **Race** tab: every side's place at the end of each week, two of
them picked out, and who has climbed and slid in the last few. It starts once the sides have
played about three each. Their tables can also be read for home matches, away matches and the
last six. All of it is counted on the phone from the results `/sports/season` sends.

### The whole draw

A cup has a **Bracket** tab. ESPN has no bracket, only matches with the name of their round, so
`backend/cup.js` pairs up the legs, adds them up and stands each tie beside the one its winner
went on to. It is drawn from the quarter-finals on, with the round of 16 before them; a cup that is
drawn afresh each round has no tree before that, so it is a list. Until this season's knockout
is drawn, last season's is shown and says so.

### In the phone's own calendar

**Alerts > iPhone Calendar** gives a `webcal://` link to every match of the teams you follow,
which the phone then keeps up to date by itself, a few times a day. The address is a long random
one of its own, and opens the calendar and nothing else. If any team's list cannot be fetched
the answer is a 503 and not a shorter calendar, which would take matches off the phone.

### Your predictions

Call a football score (3 points for the score, 1 for the result) or a cricket winner (1 point),
in the match's preview or from **Your predictions** on the board, until it starts. They are kept
with your other choices, on the phone and on the server, the newest 200 of them. Once a match is
over the phone asks for its result and what the bookmakers had made of it, and sets how many
results you called right against how many their favourite did. The full-time alert says how
yours did.

### Moving around a match

Swipe sideways for the next tab (not from a chart, or from anything that itself scrolls
sideways), and pull the sheet down to put it away. A live match says under its score who is
ahead: the chance of winning in a limited-overs match, or who has had the last ten minutes of
a football match. More than three substitutions are folded into one line under the moments.
The share button draws the match on a 1080 by 1080 canvas and hands the picture to the phone's
share sheet; where there is none, it is saved. Only the first tab has the whole header; the
others keep the score and give the rest of the room to what is being read.

### Leagues

**Two ids for the same competition.** ESPN answers two ways about football. Its
scoreboard *header* numbers each competition — `3951` — and its scoreboard
*API* wants the slug — `esp.copa_del_rey` — and rejects the number with a 400.
Following a competition off the discovered list used to save the number, so the
follow could never be fetched: no matches arrived, ever, and the chip in
Following read `soccer/3951`, because there was nothing to learn a name from.

Competitions are now keyed by the slug, which the header supplies alongside the
number. A follow already saved under a number is looked up and rewritten the
first time the board is built, and written back, so it heals itself without
anybody re-picking anything — and until it is rewritten, matches arriving under
the slug still match the number the phone holds. A number the header no longer
lists belongs to a competition that has finished; it is left on the list rather
than quietly deleted.

Cricket is the other way round: its header gives the number as the slug, or
gives none at all, and the scoreboard takes the number. So cricket keeps the
number, and nothing about it changed.

**A name outlives a restart.** What ESPN calls a competition used to be held in
memory alone. Render restarts the free tier often, and discovery only lists
competitions with a match in the next fortnight — so a tour between legs or a
league out of season had nothing to re-learn its name from, and showed as its
own id until it next played. Names now live in `store.sportsLabels`, which is
durable, and `/sports/my-board` sends the name of every competition you follow
whether or not it has a match today, so the phone's own cache can fill in the
quiet ones.


Football: Premier League, LaLiga, Serie A, Bundesliga, Ligue 1, Eredivisie, Primeira Liga,
Championship, FA Cup, Carabao Cup, Champions/Europa/Conference League, Nations League,
FIFA World Cup + UEFA qualifying, AFCON, Indian Super League, MLS, Liga MX.

Cricket: IPL, ICC Cricket World Cup, Champions Trophy, Big Bash, Sheffield Shield,
Ranji Trophy, County Championship, T20 Blast.

Beyond that fixed list, every cricket and football competition ESPN currently runs is
discovered automatically, roughly 28 cricket competitions on a normal day, most of them
bilateral tours and domestic series.

No NBA, NFL, NHL or MLB, deliberate. Any other ESPN cricket or football
competition can be added in the page's **Other ESPN league** box using the id from its
scoreboard URL, e.g. `cricket/8082` or `soccer/bra.1`.

### HTTP API

```
GET  /sports/leagues                     league catalogue + alert kinds
GET  /sports/search-teams?sport=&q=      team directory search (any competition)
GET  /sports/series?sport=               competitions with matches in the next 2 weeks
GET  /sports/my-board?userId=&prefs=     every match the subscriber follows
GET  /sports/my-teams?ids=football:359,…   each team with its last match and its next: the badges
GET  /sports/cricket-series?league=&id=      who leads the series, and every match of it (backend/series.js)
GET  /sports/analysis?league=&id=        what lies behind the score, and three lines on it (backend/analysis.js, ai.js)
GET  /sports/worth?ids=league|id,…       how good finished matches were to watch, never who won
GET  /sports/catch-up?league=&id=&userId=   the three lines again, by the AI when it is on
POST /sports/ask         {userId, league, id, question}   a question about one match; needs GROQ_API_KEY
GET  /sports/team?id=football:359          one team, its last six and next eight (backend/teams.js)
GET  /sports/day?from=&to=   every match between two moments, a day apart
GET  /sports/season?league=  how good each side is and what is left to play
GET  /sports/cup?league=     a cup's rounds and ties, and who went through
POST /sports/calendar        { userId } -> the address of that phone's calendar
GET  /sports/calendar/:key   that calendar, as text/calendar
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
GET  /sports/recap?userId=&tz=&prefs=       yesterday, today, tomorrow and a week either way, in words
POST /sports/morning     {userId, which}  send the morning or the evening catch-up now
POST /sports/poll-now                   force a poll cycle
```

`prefs` is `{ leagues: [...], follow: { cricket: [teamId], football: [teamId] },
matches: [{ id, league, at }], teams: { '<league>': [teamId] },
teamMode: { '<league>': 'only' }, football: {...}, cricket: {...},
digestMinutes, hideScores, quiet: { on, from, to }, morning: { on, at }, evening: { on, at }, tz }`. `quiet` is in whole local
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
partnerships, and the projected or required rate while an innings is live. The partnerships
are counted from the ball feed (`standsOf`), because the cards give each batter the runs of
a different stand; where the balls are not all there, only the stand's total is shown. One `/summary`
call feeds all of that.

A match only sits on its league's scoreboard for about a day, but the summary outlives it,
and it carries the same header the scoreboard would have given. So when an id is not on
the board, the event is rebuilt from that header instead of 404ing, and last night's
result still opens with its line-ups, its stats and its scorecard intact. The two feeds
spell a crest differently — `logo` on the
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

Two ESPN bases are in play, and which one holds what is not guessable: the scoreboards
and summaries on `site.api.espn.com/apis/site/v2`, and the standings on
`site.api.espn.com/apis/v2`.

`/sports/standings` works for both sports off the `apis/v2` base. It returns every
group, and the stat names are
normalised across sports (football says `wins`, cricket says `matchesWon`).
Each sport block holds one boolean per moment. Older flat `events` prefs, and leagues
from sports no longer covered, are migrated away automatically.

### Look and feel

**Less on the page, nothing fewer to do.** Six things were taking room and
giving nothing back.

The venue was the biggest. "Emirates Stadium · London, England" under every
one of twenty matches is nineteen lines of England — a row says the town now
and the match sheet still says the whole address. The city comes from ESPN's
own address field rather than being cut out of the venue string on the phone,
because some grounds carry the town in their name and some do not; it falls
back to the state and then the country, since "somewhere in Australia" beats
a blank line. A board cached by an older version of the app has a venue and
no city, so that still shows the long form until the next refresh.

Then: the sport tag on every card header, which told you in capitals what
`Premier League` had already said; the match count beside every section
heading, when the matches are right there to be counted and the line under
the title already says how many are live; and the two grey discs on every
live tile, which made a four-tile strip sixteen things to look at — the cross
and the bell keep their place, their size and their 44pt reach, and simply
stop being drawn as buttons until there is a reason to notice them. A bell
that is actually alerting stays filled, because that one is saying something.

The sentence under **Teams** and **Tournaments** explaining what each is for
is worth reading on the day you install the app and is furniture every day
after. It now stays while the section is empty and goes when it is not — and
comes back if you empty the section again, because it is a state of the
section rather than something used up.

And there is one heading style instead of three. `ON NOW`, `CRICKET`,
`OTHER ESPN COMPETITION` were 11px capitals with letter spacing, sitting
beside competition names set in title case. The match sheet already had the
quiet version of that rule; now the whole app does.

**The title folds away.** "Hello Aditya", the title and the date were pinned
to the top for the whole session, holding a quarter of a 664pt screen even
when you had scrolled to the bottom of the list. They now slide up and hand
the line to a compact title, on the same row as the refresh button, which
does not move. The sport control stays, because it is the one thing up there
you tap. 175pt becomes 121.

Two thresholds, 28 and 60, not one: folding the title makes the page shorter,
which scrolls it a little further, which would unfold it again. The gap
between the two absorbs that.

**A goal rolls.** The number this app exists to tell you about was arriving as
a silent character swap under a green flash. The old one rides up and out
while the new one rises into its place, inside a box one line tall so neither
is ever seen outside it, with the cell's width pinned for the duration so a
second digit cannot shove the row sideways. Only the number: a cricket aside
like `(20 ov)` changes every over and would strobe.

**The row becomes the sheet.** The crests and the score travel from where you
tapped them to where the sheet draws them, and the tabs, the body and the
title bar come up underneath. The sheet's own slide is off while that runs —
a panel climbing the screen under crests flying across it is two animations
arguing — so the crests carry the motion instead.

This found a bug worth more than the animation: `drawSheet` rewrote the hero
on every call, so the match detail landing a few hundred milliseconds later
threw the crests away mid-journey, and a live sheet blinked its score every
twenty seconds for nothing. The hero is now redrawn only when it would say
something different.

**Club colour, made safe.** ESPN ships a colour per club and it cannot be used
as sent: Newcastle come back as `000000`, Leeds and Fulham as `ffffff` —
nothing at all on a black page and on a white one. So the hue is kept and the
lightness is pulled into a band the current theme can show (48–76% on dark,
28–56% on light), and where a club's primary will not survive that, its second
colour is tried first. Newcastle get their navy, Leeds their yellow, Coventry
their sky blue, and every one of them is visible in both themes.

It shows in two places: the lettered stand-in worn by a side with no crest on
record — most of domestic cricket — is drawn in the club's colour instead of
being one more grey pill, and a three-pixel hairline of both clubs runs down
the edge of the card. Both clubs or neither: one colour against a grey half
says the other side is nobody. Rows sit flush inside a card, so the hairlines
stack into one continuous edge down the whole competition, and the card clips
its own corners, so the ends are rounded for free.

The answer depends on the theme, so the rows are drawn again when the theme
changes — including when "Automatic" changes its own mind at sunset with the
app still open.

**Live, upcoming and finished are different materials.** A match happening now
and one that ended three hours ago were the same grey card with the same
shadow, and a green dot was the whole difference. A live card now carries a
trace of the live colour in its surface and a soft lift off the page; a
finished card settles back toward the background and stops casting a shadow;
upcoming is the ordinary card, which is what it is.

**The clock keeps time.** Between one poll and the next the minute sat still,
and a match stuck on 67' reads as a page that has stopped caring. It is
carried forward on the phone now — but only where that cannot invent
anything. A plain `67'` and nothing else: a clock already in stoppage time
(`90'+6'`) is counted by a referee, not by arithmetic, and cricket has no
clock at all. It stops dead at 45 and 90, because what comes next is half
time or full time and neither is ours to announce. And it gives up entirely
if the last board is more than three minutes old, which means the poll is
failing or the phone is asleep — a clock that runs while nothing is being
checked is a lie, not a flourish.

**A warning with nothing to press gets one line.** "Notifications are
blocked", "no notifications in this browser", "add to Home Screen first" —
all three are permanent until you act somewhere else, and all three were a
three-line card wedged between your live matches and your list, every single
time the app opened. They are one tappable line now, which opens Alerts where
the whole explanation already lives; the full sentence still goes to a screen
reader. "Live updates are off" keeps its card, because that one has a button
on it that does something.

**What is on right now sits across the top.** Before anything else the first
page draws, `drawLiveStrip()` puts a square tile on screen for every match in
progress: the clock in green, the two sides with their scores, the
competition along the bottom. The rail scrolls sideways and snaps, and runs
to both screen edges so the next tile peeks past the gutter; its own
`scroll-padding-left` keeps the first tile on the gutter, in line with
everything else, instead of letting the snap open the rail already scrolled.

Two controls ride on each tile, as siblings of the tile's button rather than
children of it, because a button inside a button is not a thing a browser
will render. The **cross** takes the tile off the strip and does nothing
else: the match keeps its row in the list underneath and stays followed. The
dismissal is kept in `sportsHiddenLive` so it survives a reload — a match you
crossed off at kick-off should not be back by half time — and is pruned to
whatever is still live, because a finished match cannot come back and its
dismissal is dead weight. The **bell** is the same per-match alert the match
sheet offers, so you can start being told about a match from the top of the
page without opening it. It has three states, because two would lie: lit
means you asked for this match by name, plain means a competition or a team
you follow already covers it, and struck through means nothing does.

**The rail keeps its own drag.** Sideways anywhere on the first page moves
through the sport filter, which meant a flick along the strip to reach the
third live match landed you on Cricket instead. A drag that starts on
something which itself scrolls sideways now belongs to that thing: the
handler walks up from whatever was touched and stands down if it finds an
element that can scroll horizontally, rather than naming the strip, so any
rail added later is out of the gesture's way too. Below the strip the flick
still changes the sport.

A tile is 158 square, and `fitTileNames()` names the sides as fully as that
will hold: the words first, and if either side's word does not fit — "Borussia
M." beside a two-goal score, "Thunder" beside `205/8` — the initials for both.
Both or neither: `ST` against `Strik…` is worse than `ST` against `AS`. Which
is which is asked of the browser once the tile is on the page, for the same
reason `setSheetTitle()` asks. The strip carries no heading of its own; the
page title already counts what is live, and the list below still has its
`Live now`.

**A row keeps the team its name.** ESPN writes a cricket score as
`205/8 (20 ov, target 224)` — three facts in one cell, 185px of a 361px row.
That left 70px for the team, so `Sydney Thunder` wrapped onto two lines, the
two sides of the match came out different heights, and each crest sat level
with the wrong line. The score itself never gives way: it is what the row is
for. The aside does. While a match is on the overs stay and the chase target
goes, because the line above already says `Thunder need 24 runs`; once it is
over the whole aside goes, because that line now says `Strikers won by 18
runs`. `.side` also carries a `min-height`, so a name that does wrap cannot
pull its crest out of line.

**Nobody is batting once the match is over.** ESPN leaves `isBatting` set on
whichever innings happened to come last, so a finished match kept a live green
dot beside the side that had lost. `normalizeEvent` now only sets it while the
match is actually live, and the board and the widget both read it from there.

**Words, not initials.** The match sheet said `LIV v TOT` in a header with
room for `Liverpool v Tottenham Hotspur`, and the form panel said `LIV` in a
column with 140pt of space beside it.

`setSheetTitle()` now names the sides as fully as the header will hold, and
asks the browser which that is rather than guessing from a character count —
the answer depends on the font, the text size the phone is set to, how wide
the phone is, and whether the bell is showing, which it is only for a match
you can still be alerted about. Whole names first. Then the word a side is
known by: ESPN's short name, which is a word for most football clubs
(`Spurs`, `Man City`) but an initialism for cricket (`MS`, `AS`) — and where
it is initials the last word of the full name says more and costs nothing, so
`Melbourne Stars v Adelaide Strikers` becomes `Stars v Strikers`. Then
initials, which is all that is left for a pair like Arunachal Pradesh and
Madhya Pradesh: their last words are the same word, and `Pradesh v Pradesh`
names neither of them.

The title is chosen again whenever the bell appears or disappears, because
that is what decides how much of the header is left.

**One detent.** The sheet was sized to whatever its tab held, so moving from
Table, which is twenty rows, to an empty "team news is not out yet" threw it
most of the way down the screen and back again. It is one height now, and the
body scrolls inside it.

**44pt under everything you tap.** A 34px circle is the right size to look at
and the wrong size to hit. The refresh, bell, close and dismiss buttons keep
their artwork and carry an invisible 44pt hit area, which is what Apple asks
for — and so, now, does every other control on the page. A sweep of all three
views and the match sheet found the segmented controls at 34pt tall, the
competition chips at 36 and the switches at 51×31, each of them something you
hit with a thumb on a train. None of them changed size: iOS itself draws a
segmented control 32pt tall and a switch 51×31, so what is wrong is the reach,
not the drawing, and a pseudo-element extends the reach for free. The switch
reaches with `::before`, because its `::after` is already the knob.

The browser suite walks every button, link, input and tab on each screen and
fails on anything whose reach — the larger of the element, its `::before` and
its `::after` — comes in under 44.

**A side with no crest.** `.bigscore` sized the crest and forgot the stand-in,
so a side ESPN has no logo for, which is most of domestic cricket, put a 28px
lettered pill beside a 42px badge and the sheet's hero came out lopsided. The
stand-in is now drawn at the crest's size wherever the crest is.

**Competitions in title case, sports in capitals.** The strip tile shouted
`PREMIER LEAGUE` two inches above a card header that said `Premier League`.
Uppercase on this page means a sport — the section headings — and a
competition is a name like any other.

**An empty screen says what to do about it.** "Nothing followed yet" now sits
on a card like everything else, and carries a button that opens Following.
Filter the board to a sport with nothing on and it names the sport — "No
cricket matches from what you follow in the next two weeks" — and offers
**Show every sport**, because "nothing here" with three tabs on screen leaves
you guessing which of them is hiding your matches.

**A tab with one line in it.** Four tabs on the match sheet can come back with
a single sentence — no timeline yet, no table for this competition, team news
is not out. The sheet is one height, so that sentence sat at the top of
two-thirds of nothing. A tab whose whole content is one note now fills the
sheet and centres it.

**Spacing.** Every gap, padding and margin on the page comes from one scale —
2, 4, 6, 8, 12, 16, 20, 24, 32 — and three names carry the structure:

| Name | Value | What it sets |
| --- | --- | --- |
| `--gutter` | 16px | page edge to content, and the sheet's own edge |
| `--pad` | 16px | a card's inside edge, so card text sits at 32 from the page |
| `--gap` | 12px | between cards in a stack |

So there are two vertical lines on the page and only two: **16** for anything
that spans the page, **32** for anything written inside a card. Before this the
stylesheet held 5, 7, 9, 11, 13 and 15px alongside 8, 12 and 16, which put a
section heading six pixels in from the cards beneath it and made one card's
padding miss its neighbour's by a pixel.

Two checks keep it. `test/spacing.test.js` reads the stylesheet and fails on any
padding, margin or gap that is not on the scale, naming the line. The browser
suite measures the rendered page in all three views and fails if a block's edge
or a line of text lands anywhere but 16 or 32 — it measures the text, not the box
around it, because padding hides inside a border box and that is exactly where
the six pixels were hiding.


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
the followed-team chips.

The board paints immediately from the last cached response and then refreshes, so opening
the app never shows a blank screen. A score that changes while you are looking flashes its
row, and a goal or a wicket also raises a small banner above the tab
bar. Everything else stays quiet, because a cricket score ticks over on nearly every ball.

Matches are grouped under day headings — Live now, then Today, Tomorrow and the days
after, then Results newest first under a day of their own. Every row that is not from
today carries its date beside the kick-off time or the result, so last night's 2-1 is
never mistaken for this afternoon's.

What is too old to matter does not reach the board at all. A football result drops off
after 30 hours; a cricket one after six days, because a Test is dated from its first
morning and its result is still fresh four days later. Fixtures more than sixteen days out
go too, and so do the placeholder rounds a competition publishes before anyone has
qualified — "TBA v TBA", both sides the same id, two years away. The page applies the same
rule to its own cached board, so a week-old result cannot flash up while the fresh one
loads. `SPORTS_RESULT_HOURS`, `SPORTS_CRICKET_RESULT_HOURS` and `SPORTS_FIXTURE_DAYS`
move the lines.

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

**The gestures are the iOS ones.** Pull down on the board to refresh: the page comes with
your finger, a spinner is revealed in the gap above it, and both spring back when the new
scores are in. The pull is a non-passive listener that claims the drag as soon as it is
plainly downward, because otherwise the browser's own overscroll takes it and nothing is
left to refresh with — and the spinner draws above the header, which is sticky and
blurred and used to hide it completely. Swipe left or right to move through the sport
filter. Tap the tab you are already on to scroll back to the top.

**The top always clears the status bar.** `--top` is
`calc(max(env(safe-area-inset-top), 20px) + 12px)`. Installed to the Home Screen with a
translucent status bar, iOS sometimes reports no safe-area inset at all, and the greeting
then sits behind the clock. The floor is what the status bar needs on its own, so there
is clearance whatever the phone says.

**A Home Screen widget.** iOS draws widgets only from native app extensions, which a
web app on the Home Screen is not — so the widget is `frontend/scores-widget.js`, a script
for [Scriptable](https://scriptable.app), which is a native app whose widget runs a script
you supply. It reads `GET /sports/widget?user=<code>&n=<rows>`: the same board the app
shows, flattened into finished strings, because a widget is redrawn on iOS's schedule with
no script running in between and cannot work anything out for itself. Small shows one
match, medium three, large six, in the app's order — live first. Crests are cached on
disk, the last answer is kept so a tile with no signal shows the scores it had, and a
board with something live asks to be redrawn sooner than a quiet one.

Setting it up is four steps inside the app, under **Alerts → Home Screen widget**, which
copies the script and the phone's code to the clipboard.

The script never runs in this repo, and the first place it runs at all is a phone, where
a thrown error is a blank tile with nothing to read. So `test/widget.test.js` stubs
Scriptable's API and executes the real file: that it runs, asks for the right code, draws
the scores, and survives no signal, no code and an empty board.

**Every match says where it is being played.** The ground, its town and its country, on a
quiet line under the two sides and again in the match sheet: *Emirates Stadium · London,
England*. ESPN often writes the town into the ground's own name, so a place the name has
already given is not repeated — but the country always stays, because that is the part
that puts the match somewhere in the world.

**Type scales with the phone.** iOS exposes Dynamic Type to the web only through the
`-apple-system-body` font, so the page measures it once at boot and scales the reading
sizes by what it reports, clamped so a large setting cannot collapse a row. Browsers that
do not know the keyword are left exactly as designed. Pinch-zoom is no longer blocked.
The launch background is painted from your saved theme before the stylesheet arrives, so
opening from the Home Screen never flashes white.

## Tests

```
npm test        # the logic, no network
npm run test:ui # the same app in a real browser, also no network
```

Node's own runner, so there is no framework and no config. `test/README.md` says what
each file protects. Nothing in either suite talks to ESPN: the first versions picked a
match id from whatever was on the board that day and started failing on quiet Tuesdays,
so every request the page makes is now answered from fixtures and a failure always means
the code changed. A GitHub Action runs both on every push.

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

### Keeping subscriptions across a redeploy

The free tier hands the service a fresh disk every time anything ships, which clears
`backend/.data` and with it every phone's push subscription. Nothing is really broken —
the subscription on the phone stays valid and the VAPID pair comes from the seed — but
until the app is next opened the server does not know where to send, and that is the one
failure you cannot see from the phone.

A re-register can also come in *before* the app has read its own list off the phone's
storage, and that used to be worse than losing the subscription. The record it left held
a working push subscription and followed nothing, and `buildBoard` trusted a record over
whatever a request carried — so every board request after it was answered from the empty
record and the list the phone kept sending was ignored. The board stayed empty, the
poller had nothing to watch, no alert could fire, and `/health` reported one healthy
subscriber with push working. `buildBoard` now treats a record that follows nothing as
no record at all: it answers from what the phone sent and writes that back, because the
poller reads the record and never the query string. A record that does hold a list is
still never overwritten by a request.

So the durable half of the store is kept off the box as well. Set two variables and it
switches itself on:

```
UPSTASH_REDIS_REST_URL    = https://<your-db>.upstash.io
UPSTASH_REDIS_REST_TOKEN  = ...
REMOTE_STORE_KEY          = reminder-server:store   # optional, if one store holds several apps
```

Both are on the database page of a free [Upstash](https://upstash.com) Redis database, and
nothing is installed for it: the adapter is two `fetch` calls against Upstash's REST API.
That is also why it is Upstash rather than Postgres — no driver, no connection pool to
keep warm on a service that sleeps, and a free tier that does not expire after a month.
Leave the variables unset and the server behaves exactly as it did before, file only.

Only `subs`, `reminders` and `sportsSubs` go up. The poll baselines (`sportsSnap`,
`sportsDetail`) stay local on purpose: they are rebuilt on the first cycle after a restart
anyway, and re-uploading them every 20 seconds would spend the whole free quota keeping a
scratchpad warm. Uploads are settled for three seconds and skipped when the durable half
has not changed, so flipping four switches is one write and a quiet day is none.

Three things it takes care of, because each is a way to lose a subscription silently:

- A write that fails is retried on a backoff (15s, 30s, 1m, 2m, 5m) rather than waiting
  for whatever changes next.
- `SIGTERM` — which is what Render sends before replacing the instance — flushes anything
  still settling, so a subscription saved seconds before a deploy still lands.
- If the read at boot fails, the server will not write over a store whose contents it
  never saw. It re-reads first, folds in anything up there it does not have, and only then
  writes. Local wins a conflict, because local is the copy a phone has been talking to.

`GET /health` reports it under `store`: `kind` (`upstash` or `off`), whether the boot read
`restored`, the number of `writes`, `lastOk`, and `lastError` with `retryIn` while a retry
is pending.

### Being forgotten, from the phone's side

Even with the store off, being forgotten should cost nothing, and two things make that
true.

`/sports/my-board` takes `userId` *and* `prefs`, and the page always sends both. The id is
what the server answers from when it has a record of that phone; the leagues and teams the
phone has cached locally are the fallback when it does not. Without that, a forgotten
phone asked by id and was answered with an empty board — which reads as "nothing is on
today" rather than as a problem. The response carries `knowsYou`, and a phone that believes
it is registered and is told `false` hands its subscription over again on the spot.

That matters because registration used to happen only when the page started. A Home Screen
app is usually suspended rather than closed, so returning to it runs no start-up code at
all — and that is precisely the window a redeploy opens. So the check runs on
`visibilitychange` too, at most once a minute, silently. The subscription lives on the
phone and outlives the server's copy of it, so handing it over again is cheap, and it is
what repairs every quiet failure: keys rotated, record wiped, or a first registration that
failed while offline.

### Other free-tier notes

- **Sleeping:** a free Render service spins down when idle, and a sleeping server polls
  nothing. The built-in self-ping (every 10 min via `RENDER_EXTERNAL_URL`) keeps it awake.
- Without the off-box store, the page re-registers your subscription every time you open
  it, so opening it once after a deploy is enough to get notifications back.
- After a restart the first poll of each league only records a baseline, so you never get
  a burst of stale "goals" for matches that finished hours ago.

## Reminders (original feature)

The reminder endpoints are unchanged: `POST /subscribe`, `POST /sync`,
`POST /acknowledge`, `POST /snooze`, `DELETE /reminder/:id`. Due reminders re-push every
2 minutes until acknowledged, for up to an hour.
