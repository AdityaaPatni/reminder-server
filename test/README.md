# Tests

```
npm test        # the logic: fast, no network, no browser
npm run test:ui # the same app in a real browser, also no network
npm run test:all
```

Both suites use Node's own test runner, so there is no framework to install and
no config file. `npm test` installs the server's dependencies first, because the
tests import the real modules rather than copies of them.

**Nothing here talks to ESPN.** That is deliberate: the first versions of these
checks picked a match id from whatever was on the board that day, and they began
failing on quiet Tuesdays when the fixture they named had rolled off. Every
request the page makes is answered from fixtures in `browser/harness.js`, so a
run in January and a run in June do the same thing, and a failure always means
the code changed.

`npm run test:ui` needs Playwright. If it is not installed the browser suite
reports itself skipped rather than failing, so `npm test` still means something
on a machine without it.

## What is covered

| File | What it protects |
| --- | --- |
| `routing.test.js` | Who is told about what: boards, team filters, `only`/`except`/`all`, follows that beat a filter |
| `crests.test.js` | Which crest an alert carries, and the name-matching that must not confuse two Manchester clubs |
| `cadence.test.js` | The three poll speeds and the floor under them |
| `staleness.test.js` | What drops off the board: old results, distant fixtures, bracket slots with no sides |
| `wording.test.js` | What the phone actually says — the whole composed notification: what goes in the title, what goes underneath, and that no fact is said twice |
| `prefs.test.js` | Preferences from builds that no longer exist, quiet hours across midnight and across time zones |
| `store.test.js` | Coming back from the off-box copy without losing a phone |
| `spacing.test.js` | The spacing scale: no padding, margin or gap off 2/4/6/8/12/16/20/24/32 |
| `leagueids.test.js` | The id a competition is followed under, and moving a follow off one ESPN will not answer to |
| `browser/app.test.js` | Opening with no signal, the catch-up strip, the alert log, and whether the rendered page lines up |

## Adding one

Fixtures live in `test/helpers.js` (logic) and `test/browser/harness.js`
(browser). Build events from those rather than writing a new literal, so a
change to the normalised shape shows up in one place.
