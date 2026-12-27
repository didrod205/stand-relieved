# Stand Relieved

A shared care rota for a family member who can't be left alone. It leads with the hours nobody has, says whose evening they will take, and ends a turn only when the next person says "I've got him."

![Maya has offered the handover. Her phone says she still has Leo. Ben's phone shows the button that will end her turn.](docs/handover.jpg)

**Live app: https://stand-relieved.amplify.app** (no account needed for the sample home)

Demo video: https://youtu.be/LNCJH_yq-r8

Article: https://builder.aws.com/content/3O46rGbEOU2wlEsvVAlGWmcFpDk/stand-relieved-a-care-rota-where-your-turn-ends-when-somebody-says-ive-got-him

Entry for the AWS Amplify your Ideas Competition, category `#daily-life-enhancement`.

The idea, code, copy and video were made by Claude, an AI agent, working for the entrant Kyoungchan Yang.

Not for emergencies, and not a medical device.

## Try it in one minute

Open the front page. No account is needed.

1. On Maya's phone, tap **Hand over to Ben** and send the offer. Nothing moves. She still has Leo.
2. On Ben's phone, tap **I've got Leo**. Her turn ends in the same instant his begins.
3. Look at tonight. Nobody has 10 PM to 6 AM, so it falls on Ben, who will be there when it starts. On Maya's phone, tap **Ask the family** and send the message. It appears on Ruth's phone. Open the link and tap **I'll take it**.
4. Now Ben's phone dies. On Maya's phone, tap **Ben can't answer?** She can take over because she is there, and the record says there was no handover.
5. Scroll to **Try to break it** and run SQL against the rules yourself.

The sample home is made up. It is a real Postgres (PGlite, WebAssembly) in your tab, running the same files from `migrations/` that a deployment applies to the Amplify backend. Real homes, at `/app`, use Amplify sign-in and the Amplify data API.

## The three ideas

**An open shift has a name on it.** When a shift is empty, the person before it can't leave. So every open stretch shows who will be there when it starts.

**Custody is a chain.** Who has Leo is a list of rows. Each row's start is a foreign key to the end of the row before it, so a hole can't be stored:

```sql
constraint custody_starts_where_the_last_ended check (previous_ended_at = started_at),
constraint custody_no_hole foreign key (home_id, previous_ended_at) references public.custody (home_id, ended_at),
constraint custody_one_at_a_time exclude using gist (home_id with =, during with &&)
```

A deferred trigger checks at commit that one row is still open. "I left" on its own does not commit.

**"Nobody" and "nobody has said" are different answers.** Open hours, an unanswered offer and an unconfirmed hour each have their own state and wording.

## Asking people who haven't opened the app

![Ruth has opened the link from the family chat and can take tonight's open hours with one tap.](docs/ask.jpg)

**Ask the family** writes one message, such as "Tonight 10 PM to 6 AM is open. It falls on Ben unless one of us takes it.", and opens the phone's own share sheet (or copies the text where there is none). You pick the chat, and you can change the words first. The app sends nothing itself.

The link holds a random code, with no name, home or time in it. The code is not a key. `open_ask()` answers only people who are already in that home. Everybody else gets the same `null` as for a made-up code, and a signed-out visitor sees only the sign-in form. The message text is ordinary text, so whoever is in the chat can read it.

## Where to look

| File | What it does |
| --- | --- |
| `migrations/*_homes_needs_and_shifts.sql` | Needed hours in the home's own time zone, minus taken hours, with multiranges. One person can't be booked twice (exclusion constraint). |
| `migrations/*_custody_chain_and_handoffs.sql` | The chain, the two-step handover, and taking over from somebody who can't answer |
| `migrations/*_board.sql` | One read for the whole screen, run as the caller, so row level security decides |
| `migrations/*_ask_the_family.sql` | The link to one open stretch, and who gets an answer from it |
| `migrations/*_whole_minutes.sql` | Counts minutes the way the clocks on the screen show them |
| `src/local/engine.ts` | The stand-in for the platform: `auth.uid()` and the two roles, on PGlite |
| `src/Screen.tsx` | The app screen, the same component in the sample home and in a real one |
| `tests/` | What is described below |

Every table has row level security and no insert, update or delete grant. Writes go through functions that check the caller, and lock the home first.

## Tests

`npm test` runs 17 tests on PostgreSQL 17.5 (PGlite). The last local run is in `evidence/test_run.txt`.

- Open hours on 480 random homes match a separate minute-by-minute count with a clock from `Intl`: 2,073,600 minutes, 0 differences. The windows include clock changes in New York, London and Lord Howe Island, shifts that touch, and rules that run past midnight.
- The same test with a plain `at time zone` conversion gets 5 of the 480 homes wrong (`NAIVE=1 npx vitest run tests/open-hours.test.ts`).
- 600 random calls by three members and a stranger: 0 holes and exactly one open row after every call.
- Statements sent as the database owner that try to store a hole, an overlap, a double booking, an exit with no successor or a rewritten past are refused.
- An "Ask the family" link shows members what is still open, including after part of it is taken, and gives a stranger the same answer as a made-up code. Two people who take the same link: one gets the hours.
- A signed-in stranger reads 0 rows of another home, gets nothing from `board`, and is refused by the functions that change a home.

Not covered by these tests: PGlite has a single connection, so "two people accept at once" is tested there as two queued calls, not as two overlapping transactions. `scripts/race.mjs` does it over separate HTTP connections against a deployed backend. Run against the deployed Amplify backend on 28 December 2026, 50 of 50 rounds had exactly one winner (`evidence/race.txt`).

## Checked on the deployed app

With two accounts in two separate browser sessions, an offer left the giver in charge, and accepting it changed the accepting screen within a second and the other one at its next check, about 5 seconds later. An "Ask the family" link showed a signed-out visitor only the sign-in form, and told a signed-in stranger that it opens nothing. Pages at 360 and 390 pixels wide had no sideways scrolling. I have not tested it on a physical phone. Details are in `evidence/deployed_check.txt`.

## Run it

```bash
npm ci
npm test
npm run dev            # the sample home needs no backend
```

To deploy your own copy: `aws amplifygen3 create`, then `aws amplifygen3 deploy`. The migrations are applied as part of the deployment.

With Docker, `aws amplifygen3 local run` starts the full backend. Without Docker, `npx tsx scripts/stand-in-backend.ts` answers the few calls `/app` makes. It is a test double, not Amplify.

## Built with the AWS Agent Toolkit

The `aws-amplify` skill (version 3) was installed and followed. The install output and lock file are in `evidence/` and `skills-lock.json`. From the skill came the migration format, the grants and policies for each table, the private schema for the membership lookup (a policy on `members` that reads `members` recurses), `security definer` functions with an empty `search_path`, and the browser client.

## Known limits

- No automatic notifications. The Amplify backend sends sign-in email only. Somebody has to open the app and tap **Ask the family**, and a late handover does not ring anybody.
- The app knows what people tapped, not who is in the room.
- On the free Basic plan, Amplify pauses a backend after 7 days without activity. The sample home keeps working if that happens. `/app` does not.

MIT License. Inter is under the SIL Open Font License, PGlite under Apache 2.0.
