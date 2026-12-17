# Hotel autopilot

A program that runs a 20-room hotel by itself through the hotel system's API. It:

- gives every arriving guest a room that is free, clean and suitable, including what the guest wrote in their booking comment
- keeps housekeeping and repairs inside their time limits
- answers guest messages with the right topics and escalation
- turns the mid-day incident notice into concrete actions before its deadline

A live dashboard lets the duty manager watch everything and take over at any moment. An AI photo check makes staff prove that a room was really cleaned or a fault really fixed, and sends anything doubtful to a person.

Everything the program decides is written down with its reason, so the day can be audited afterwards.

## Run it

You need Node.js 18.17 or newer (`node -v`).

```bash
npm install
cp .env.example .env          # on Windows: copy .env.example .env
# open .env and set HOTEL_API_KEY, plus GROQ_API_KEY and/or GEMINI_API_KEY
npm run check                 # tests every key and says in plain words what works
npm start
```

`npm start` always talks to the real hotel system. The simulator described below is used only by `npm run demo`.

Then start a practice day (or the final run) on the task page. The program waits for the day, picks it up by itself and opens the dashboard at <http://localhost:4000>. When the day ends it writes a report to `reports/` and waits for the next day, so it can stay running between practice days.

| Command | What it does |
|---|---|
| `npm start` | Run the autopilot against the hotel system |
| `npm run check` | Check the hotel key and every AI key, with a plain-English result for each |
| `npm run probe` | Read-only check: shows what each endpoint returns and how the program reads it |
| `npm run demo` | A full simulated day on your own computer (no key needed), scored at the end |
| `npm run demo -- --fast --no-ai` | The same, 16 hotel hours in under 3 minutes, rules only |
| `npm run cli -- assign B1042 204` | Call the hotel system by hand (`status`, `rooms`, `bookings`, `events`, `assign`, `clean`, `repair`, `reply`) |
| `npm test` | Unit tests |

The program works without an AI key: every AI step has a rules-based fallback. With keys, guest messages, booking comments and the notice are understood much better. Several providers can be set at once (Groq, Gemini, OpenAI, Anthropic, OpenRouter):

- Each job goes to the provider that suits it. Groq answers guest messages and comments fast. Gemini, the stronger model, plans the notice and checks photos.
- If one provider fails, the other takes over, and the rules come last.
- A rejected key switches that provider off with a message saying which `.env` setting to fix. A usage limit pauses the provider until it may be used again.
- Models are picked automatically from what each key can use, so a renamed model never breaks the run.
- Both Google AI Studio keys (`AIza…`) and Vertex AI express keys (`AQ.…`) work for Gemini.
- Keys are read only from `.env` and are blanked out of every log line.

## How it works

```mermaid
flowchart LR
  API[(Hotel system)] -- events, rooms, bookings, status --> C[Careful client<br/>max 4 requests/s, retries, backoff]
  C --> S[Hotel state<br/>events beat the hourly report]
  S --> P
  subgraph P [Planners, every second]
    R[Rooms<br/>assign, pre-assign, lookahead]
    H[Housekeeping<br/>latest-start-first]
    M[Repairs<br/>safety first, then deadline]
    N[Notice<br/>plan, steps, deadline]
  end
  S --> G[Guest messages<br/>understand, act, reply]
  AI[[AI: comments, messages,<br/>notice, photos]] -.-> G & N & R
  RU[[Rules: fallback<br/>and safety net]] -.-> G & N & R
  P --> C
  G --> C
  S --> D[Dashboard and<br/>manual control]
  ST[Staff chat or WhatsApp:<br/>photo of finished work] --> Q[AI photo check,<br/>then human review] --> D
```

The core decisions (which room, which cleaning first, which repair first, when to escalate) are plain code that can be tested and explained. AI is used only where language has to be understood: guest messages, booking comments, the notice text and staff photos. Every AI answer is checked against a strict schema, times out after a few seconds, and falls back to rules, so a slow or missing AI never stops the hotel.

### Rooms for arriving guests

- A room is suitable when it is at least the booked type, on floor 1 for step-free guests, and fits what the guest wrote (party size, cannot use stairs, floor wishes).
- Rooms are prepared ahead: about 75 hotel minutes before a guest is due, the best ready room is assigned. That way check-in is instant even if the hotel system is slow at that moment. Until the guest arrives this can still be changed, and that does not count as moving a guest.
- A guest at the desk without a room gets the best free, clean, suitable room immediately. If none is free, the room that will fit them is cleaned first.
- Big rooms and floor-1 rooms are kept for the guests who will need them. Before choosing, the program plays out the rest of the day's arrivals and avoids choices that would leave a later guest (a wheelchair user, a family) without a fitting room.
- If no room can satisfy every wish, a compromise is only accepted close to arrival, or when the guest would otherwise leave. If a fitting room is coming out of cleaning within a few minutes, the guest waits for it.

### Guest comments and messages

- Comments are read once when a booking appears. The rules answer is instant and the AI answer replaces it a second later. Example: "my father uses a wheelchair" becomes step-free, floor 1. "Vegetarian breakfast" has no room impact.
- Each message gets every topic that applies, a reply within the time limit (30 minutes when someone could get hurt, otherwise 2 hours) and `escalate = true` exactly when money back is asked for or someone could get hurt. That rule is enforced in code, not left to the AI.
- Replies never mention money. Drafts that talk about refunds, discounts, credit or anything free are replaced by a safe template that passes the request to the duty manager.
- Messages lead to actions: a broken item books the repair person for the guest's room (safety first), an early check-in moves room preparation forward, and a new room need (for example "I hurt my knee, can we be on the ground floor") updates the room choice.

### Housekeeping and repairs

- Every dirty room gets a latest start time: the earlier of its 4-hour limit and the moment a guest will need it, minus 30 minutes of cleaning. Free cleaners always take the room with the earliest latest start.
- A cleaner is never sent into a room where a guest is staying.
- One repair person: jobs where someone could get hurt go first, then the earliest deadline. Two reports about the same room become one visit.

### The mid-day notice

The notice is turned into steps the program can run:

- close rooms, and move guests out if needed
- reopen rooms
- change the number of cleaners or repair staff
- clean, repair or keep free specific rooms
- update a booking or move a guest

Each step is tracked against the deadline, and the dashboard shows a countdown. Anything the program cannot do by itself becomes a task for a person on the dashboard. The duty manager can also re-plan by typing an instruction in plain words, for example "also keep room 105 free".

### Moving guests

Guests are only moved for a reason: their room was closed by the notice, their booking changed so the room no longer suits them, or they asked for a room they need. Every move is logged with its reason.

### Errors you can act on

Every failure is logged as a sentence that says what was being done, what went wrong and what to check, never as a bare code. For example:

- `Could not give room 204 to Anna Rossi (B1042): the hotel system refused: "Room is not clean" (HTTP 409 Conflict)`
- `Cannot start yet - the hotel system rejected the key (HTTP 401 Unauthorized) - check that HOTEL_API_KEY in .env is exactly the key on the task page`
- `AI: Groq usage limit reached for now (HTTP 429 Too Many Requests: …). Using the other provider or the rules meanwhile.`

Technical details such as stack traces go only to the log file in `logs/`.

### Treating the old system with care

- Never more than 4 requests in any rolling 1.15 seconds (the limit is 5 per second). Guest-facing writes go before polling.
- Retries with backoff on timeouts and 5xx errors. A pause when the system says "slow down" (429).
- The booking report is refreshed only once an hour, so it never overwrites anything an event has already told us, and statuses never move backwards.
- If the program is restarted mid-day (for example after a code change during the run), it replays the day's events and remembers which messages it already answered (`data/runtime-state.json`), so nothing is done twice.

## The extra: photo proof of work

Housekeeping and maintenance are where a hotel loses most time to checking. A supervisor has to walk to each room to confirm it was cleaned before a guest goes in. This project automates that check and keeps a person in the loop where it matters:

1. When a cleaning or repair finishes, staff get a message in the staff chat (`http://localhost:4000/staff`, made for phones) asking for one photo.
2. A vision model checks the photo against the hotel checklist: bed made, floor clear, no rubbish, bathroom clean, nothing left behind. For a repair, it checks that the fault looks fixed.
3. Clear pass: approved automatically. Clear fail: sent back to the staff member with the reasons. Unclear, poor photo, no AI, or no photo within 30 minutes: it goes to the supervisor's review queue on the dashboard, who approves or sends it back with one click.
4. Optional real-hotel mode (`QA_GATE_ROOMS=true`): a cleaned room is only given to guests after its photo is approved. It is off for the scored run, because nobody sends photos there.

Many hotel teams coordinate on WhatsApp, so the same check can also run on a WhatsApp number through the Meta WhatsApp Cloud API (`src/qa/whatsapp.ts`). It is off by default. It verifies webhook signatures, accepts only listed staff numbers, downloads the photo and replies with the verdict.

## Dashboard

`http://localhost:4000` opens a React dashboard (source in `web/`). A side menu leads to one page per job, and each page says in one line what it is for:

| Page | What it shows | What you can do there |
|---|---|---|
| Overview | Guests waiting, rooms ready, unanswered messages, open repairs, and a list of what needs a person | Jump straight to the problem |
| Rooms | All 20 rooms by floor, colour-coded: ready, kept for a guest, guest staying, needs cleaning, being cleaned, being repaired, closed | Send a cleaner, report a fault, create a new 4-digit door code (the old key stops working), close, reopen or keep a room free |
| Arrivals & guests | Today's arrivals, what each guest asked for and what that means for the room, who is staying, every move with its reason | Choose a room for a guest from a ranked list |
| Guest messages | Each message, its topics, the reply sent, time taken, and whether the manager was told | Reply by hand when the automatic reply failed |
| Cleaning & repairs | Who is busy, the cleaning order with the latest start time, the repair queue | Change staff on duty, report a fault, clean a room now |
| Notices | The notice, its plan, a checklist of steps and the deadline | Mark a manual step done, re-plan with an instruction, enter a notice |
| Photo checks | Staff photos, the AI's verdict and checklist | Approve or send back photos the AI was unsure about |
| Activity log | Every decision with its reason, filterable and searchable | |
| System | Hotel-system connection, AI services and their status, today's numbers | Open the end-of-day report |

The sidebar also has a pause switch for the autopilot. The layout works on a phone: the menu folds away and tables turn into cards. Staff use `http://localhost:4000/staff` on their phones to send room photos.

The built dashboard is committed in `src/dashboard/app`, so `npm start` needs no build step. After changing `web/`, run `npm run ui:build`; for live reload while the autopilot runs, use `npm run ui` and open `http://localhost:5173`.

At the end of each day a report (`reports/day-*.md`) lists arrivals served, guest wishes honoured, cleaning and message time limits, repairs, the notice, every move and the requests the duty manager has to follow up on (money and safety).

## Tested against a simulated hotel

`src/sim/` is a local stand-in for the hotel system with the same endpoints and rules. It also has the awkward parts of an old system: the rate limit, random 500 errors, slow answers, and a booking report that lags behind. Each simulated day has overnight guests, 11 to 17 arrivals with comments, same-day bookings, changes, cancellations, about a dozen guest messages and one of four mid-day notices: burst pipe, cleaner off sick, fire inspection, repair person away. At 22:00 it scores the run with the task's weights and lists what went wrong.

Results without any AI key (rules only, fast speed, 3% injected server errors):

| Seed | Notice | Rooms /30 | Comments /15 | Cleaning /10 | Messages and repairs /20 | Notice /25 | Total |
|---|---|---|---|---|---|---|---|
| 1 | Cleaner off sick, keep room 401 free | 30 | 15 | 10 | 19.6 | 25 | **99.6** |
| 2 | Fire inspection: floor 4 empty until 17:00 | 27.7 | 12.5 | 10 | 20 | 25 | **95.2** |
| 3 | Repair person away, heater to fix | 30 | 15 | 10 | 20 | 25 | **100** |
| 4 | Burst pipe: rooms 203-205 closed | 30 | 15 | 10 | 20 | 25 | **100** |
| 6 | Fire inspection: floor 4 empty until 17:00 | 30 | 15 | 10 | 19.5 | 25 | **99.5** |
| 7 | Repair person away, heater to fix | 30 | 15 | 10 | 20 | 25 | **100** |
| 8 | Burst pipe: rooms 203-205 closed | 30 | 15 | 10 | 19.5 | 25 | **99.5** |
| 9 | Cleaner off sick, keep room 401 free | 30 | 15 | 10 | 19.5 | 25 | **99.5** |

Average 99.2. Seed 2 is an over-full afternoon: floor 4 is closed for the inspection and a guest asks to arrive early, so one guest cannot be placed. The other lost points are message topics where the rules and the simulator disagree (for example whether "I smell gas" is also a room problem). With an AI key, message topics and notice plans no longer depend on keyword rules.

Reproduce any row with `npm run demo -- --fast --no-ai --seed <seed>`.

## Project layout

```
src/
  api/        careful client for the hotel system, normalising its answers
  domain/     hotel time, room types, which rooms suit which guest
  engine/     state, event handling, rooms, housekeeping, repairs, messages, notices, crash safety
  ai/         AI gateway (several providers, routing and fallback), prompts and schemas, rules fallback
  qa/         photo proof of work, WhatsApp channel
  dashboard/  local server for the dashboard and staff chat (built app in dashboard/app)
  report/     end-of-day report
  sim/        simulated hotel and scorer
web/          React dashboard source (Vite)
scripts/      check (keys), demo (simulated day), probe (read-only API check), cli (manual API calls)
test/         unit tests
```

## Configuration

All settings are in `.env` (see `.env.example`). The most useful ones:

| Setting | Default | Meaning |
|---|---|---|
| `HOTEL_API_KEY` | none | Key from the task page (never committed) |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | none | AI keys; set one or more |
| `GROQ_MODEL`, `GEMINI_MODEL`, … | picked automatically | Override a provider's model |
| `AI_PROVIDER` | none | Try this provider first for every job, or `none` for rules only |
| `DRY_RUN` | `false` | Decide and log, but send nothing |
| `AUTOPILOT` | `true` | `false` = watch only, act through the dashboard |
| `PREASSIGN_HORIZON_MIN` | `75` | How early rooms are prepared for arrivals (hotel minutes) |
| `DASHBOARD_HOST` / `DASHBOARD_TOKEN` | `127.0.0.1` / none | Open the staff chat to phones on your Wi-Fi, protected by a token |
| `QA_GATE_ROOMS` | `false` | Only give a room to guests after its cleaning photo is approved |
| `WHATSAPP_*` | off | Staff WhatsApp channel (Meta Cloud API) |

## The business problem

A small hotel runs on many small, repetitive, time-critical decisions:

- which room for whom
- which room to clean next
- who answers a guest message, and how fast
- when the manager must be told
- what to do when a pipe bursts at 13:00

Today front-desk staff make these decisions by hand, between phone calls. Mistakes are expensive: a guest left waiting, a wheelchair user on floor 3, an unanswered safety message, a refund promised by mistake.

This project automates that routine work end to end and keeps people in charge where judgement is needed:

- refunds and safety are always escalated, and money is never promised
- doubtful photo checks go to a supervisor
- the duty manager can take over any decision from the dashboard
- every action is logged with its reason, which makes the day reviewable and the rules easy to improve
