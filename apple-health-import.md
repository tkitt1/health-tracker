# Apple Health → Tracker (Shortcut → Supabase Edge Function)

Pulls whichever of **Weight (kg), HRV (ms), VO₂ Max (ml/kg/min), Respiratory Rate (br/min), Resting Heart
Rate (bpm), Body Fat % (%), Blood Pressure (mmHg), Sleep Time (bedtime)** Apple Health actually has data
for, once a day (e.g. 7am), and merges it into the tracker's per-day data. Merged server-side field-by-field
(never overwrites other data on that day), deduped so re-running is always safe.

**Needs supporting hardware, not just an iPhone/Watch:**
- **Weight** and **Body Fat %** need a smart scale that writes to Health (e.g. Withings, Renpho). No scale
  → skip those two when building the Shortcut below; those cards just stay manual entry, same as today.
- HRV, VO₂ Max, Respiratory Rate, Resting Heart Rate, Sleep Time come from iPhone/Apple Watch alone.
- BP needs a connected cuff (e.g. Omron, Withings BPM).

**Not included:** Sleep *Score* has no direct Apple Health metric — Health tracks sleep stages/duration
(which is what powers Sleep *Time* below), not a numeric score. That card stays manual entry unless you use
an app (e.g. AutoSleep) whose score is written to Health as a custom sample — if so, tell me its HealthKit
type and I'll wire it in the same way.

---

## Step 1 — Deploy the Edge Function

This is the server-side code that receives readings from your phone and safely merges them into your data
in Supabase (it never touches your Anthropic key or runs on your device — Supabase hosts it).

1. Go to **supabase.com** → sign in → open your project (the one this app already uses).
2. Left sidebar → **Edge Functions**.
3. Click **Create a function** (or **Deploy a new function**). Name it exactly `health-import`.
4. It'll open an editor with placeholder code. **Select all, delete it**, then paste in the entire contents
   of this repo's `supabase/functions/health-import/index.ts` file.
5. Click **Deploy** (top right). Wait for it to say deployed/active.
6. Still in Edge Functions, find **Manage secrets** (sometimes under a "Secrets" tab). Add two:
   - `HEALTH_IMPORT_SECRET` — make up a long random string (e.g. mash your keyboard, or use a password
     generator for ~32 characters). **Copy it somewhere** — you'll paste this exact value into the Shortcut
     in Step 2.
   - `HEALTH_USER_ID` — go to **Authentication → Users**, find your own row (the account you sign into the
     tracker with), click it, copy the **id** (a long UUID like `a1b2c3d4-...`), paste that as the value.
   *(`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are already available to every Edge Function
   automatically — you don't set those.)*
7. Your function's URL is:
   `https://ztxrnqmpbgkzqjzehgke.supabase.co/functions/v1/health-import`
   (You'll paste this into the Shortcut too.)

**Quick test it deployed correctly:** open a terminal and run:
```
curl -X POST https://ztxrnqmpbgkzqjzehgke.supabase.co/functions/v1/health-import \
  -H "Content-Type: application/json" \
  -d '{"secret":"wrong","readings":[]}'
```
You should get back `{"error":"unauthorized"}` — that confirms the function is live and checking the
secret (it's *supposed* to reject "wrong"). If you get a network error or 404, the deploy didn't take —
redo step 4-5.

---

## Step 2 — Build the iOS Shortcut ("Sync Health to Tracker")

Open the **Shortcuts** app on your iPhone → **+** (new shortcut) → rename it (tap the name at top)
to **Sync Health to Tracker**.

You're building one shortcut that: reads a batch of Health samples → builds one JSON list → POSTs it once.

### 2a. The straightforward metrics (latest sample today)

For **each** of these you have the hardware for — HRV, VO₂ Max, Respiratory Rate, Resting Heart Rate,
Weight, Body Fat Percentage, Blood Pressure Systolic, Blood Pressure Diastolic — repeat this mini-recipe:

1. Add action **Find Health Samples**.
2. Set **Type** to the metric (tap "Health Sample Type", search for e.g. "Heart Rate Variability").
3. Tap **Sort By** → **End Date**, direction **Latest First**.
4. Tap **Limit** → turn on, set to **1**.
5. Add an **If** action: If (the Find Health Samples result) **has any value**.
   - Inside the If: add **Get Details of Health Sample** → **Value**. Rename/save this as e.g. `HrvValue`.
   - Add another **Get Details of Health Sample** → **End Date**. Add a **Format Date** action on it →
     format **Custom** → `epoch` or use "Unix Time" if offered (you want milliseconds — if Shortcuts only
     gives seconds, multiply by 1000 with a **Calculate** action). Save as e.g. `HrvTimeMs`.
   - Add a **Text** action to build the JSON snippet for this one reading:
     `{ "metric":"hrv", "date":Date, "t":HrvTimeMs, "v":HrvValue }`
     (swap in the right metric name/variables — see the table below.)
   - Add this Text result to a **List** variable you're accumulating (call it `Readings`) — use
     **Add to Variable**.
6. **End If.**

Do this once per metric, reusing the same pattern. Metric name ↔ Health Sample Type ↔ JSON field:

| Card | Health Sample Type (search this) | metric name | value field |
|---|---|---|---|
| HRV | Heart Rate Variability SDNN | `hrv` | `v` (ms) |
| VO2max | VO2 Max | `vo2max` | `v` (ml/kg/min) |
| Respiratory Rate | Respiratory Rate | `resprate` | `v` (breaths/min) |
| Resting HR | Resting Heart Rate | `restinghr` | `v` (bpm) |
| Weight | Weight | `weight` | `v` (kg — if your scale reports lb, add a **Calculate** action: `÷ 2.20462`) |
| Body Fat % | Body Fat Percentage | `bodyfat` | `v` (Health gives a 0–1 fraction — **multiply by 100** with Calculate before using it) |

**Blood Pressure is one exception** — it's two linked values (systolic + diastolic) that must share one
timestamp, so build it as a single dictionary instead of two:
- Find Health Samples → type **Blood Pressure Systolic**, latest, limit 1 → get its Value (`SysValue`) and
  End Date (`BpTimeMs`).
- Find Health Samples → type **Blood Pressure Diastolic**, latest, limit 1 → get its Value (`DiaValue`).
- Build: `{ "metric":"bp", "date":Date, "t":BpTimeMs, "sys":SysValue, "dia":DiaValue }`

At the very top of the shortcut (before all of this), add:
**Get Current Date** → **Format Date** → Custom format `yyyy-MM-dd` (local time) → save as `Date`.
This is the value every reading above uses for `"date"` — it's fine for same-day readings like weight or
resting HR. **Sleep Time is different — see 2b.**

### 2b. Sleep Time (the tricky one)

Bedtime doesn't belong to "today" (when the Shortcut runs at 7am) — it belongs to **last night**, the
evening the Evening Routine card is tracking. So this one step uses the sleep sample's *own* date instead
of the `Date` variable above.

1. **Find Health Samples** → Type = **Sleep Analysis**.
2. **Filter**: Start Date is in the last **18 hours** (catches an overnight sleep session even if you're
   running this a bit before/after 7am).
3. **Sort By** → **Start Date**, direction **Oldest First** (you want the *first* sleep-related sample of
   the night — that's closest to when you actually went to bed).
4. **Limit** → **1**.
5. **If** it has any value:
   - **Get Details of Health Sample** → **Start Date**. This is your bedtime instant.
   - **Format Date** (Start Date) → Custom `HH:mm` (24-hour, local) → save as `SleepTimeValue`
     (e.g. `21:15`).
   - **Format Date** (the *same* Start Date) → Custom `yyyy-MM-dd` → save as `SleepDateKey` — **this is the
     evening it belongs to, use it instead of `Date` for this one reading.**
   - **Format Date** (the *same* Start Date) → Unix time in ms → save as `SleepTimeMs`.
   - Build: `{ "metric":"sleep_time", "date":SleepDateKey, "t":SleepTimeMs, "v":SleepTimeValue }`
   - Add to the same `Readings` list as everything else.
6. **End If.**

*Caveat:* if you go to bed after midnight, this attributes it to the day the sleep sample started, which
in that case would be the next calendar day, not the evening before — a rare edge case, easy to fix
manually in the app if it ever happens.

### 2c. Send it

After building every reading and adding each to `Readings`:

1. **Text** action: `{ "secret":"PASTE_YOUR_HEALTH_IMPORT_SECRET", "readings":Readings }`
   (Paste the exact secret you set in Step 1. `Readings` here should insert as the actual list variable —
   in Shortcuts, dragging the list variable into a Text field embeds it as JSON automatically if the list
   contains dictionaries.)
2. **Get Contents of URL**:
   - URL: `https://ztxrnqmpbgkzqjzehgke.supabase.co/functions/v1/health-import`
   - Method: **POST**
   - Headers: add one — Key `Authorization`, Value `Bearer YOUR_SUPABASE_ANON_KEY`
     (find the anon/publishable key in Supabase → Project Settings → API keys — it's the same one already
     in this app's `index.html`, search for `SUPABASE_ANON_KEY` if you want to copy it exactly)
   - Request Body: **JSON**, paste/select the Text from step 1.
3. (Optional but recommended) **Show Result** of the Get Contents of URL — it returns
   `{ "inserted": N, "skipped": N }` so you can confirm it worked the first few times.

**Test it manually** before automating: tap the shortcut's Play button once, in the morning, after a
full night's sleep. Check the "Show Result" output, then open the tracker app and confirm the cards
updated (you may need to pull-to-refresh or reopen the app to trigger a cloud sync).

---

## Step 3 — Automate it

1. Open **Shortcuts** app → bottom tab **Automation** → **+** (top right) → **Create Personal Automation**.
2. Choose **Time of Day**.
3. Set the time to **7:00 AM**, repeat **Daily**.
4. Tap **Next** → **Add Action** → find **Shortcuts** → **Run Shortcut** → select
   **Sync Health to Tracker**.
5. Tap **Next**, then **turn OFF "Ask Before Running"** (this is the "Run Immediately / no confirmation"
   toggle) — otherwise iOS will interrupt you every morning to confirm.
6. Save.

That's it — every morning at 7am your phone runs the shortcut in the background, pulls whatever's in
Health, and POSTs it to your Edge Function.

---

## Notes
- Re-running is always safe — duplicate readings (same metric + timestamp within 1 second) are skipped,
  and Sleep Time specifically only ever writes if that evening doesn't already have a value.
- Each reading lands on the day it belongs to and shows as the card's "latest as of &lt;time&gt;" (or, for
  Sleep Time, just the bedtime).
- The app picks up new data on next open / focus (cloud sync) — no need to keep it open at 7am.
- If a metric never appears in the app, first re-run the shortcut manually and check its "Show Result" —
  `skipped` with no `inserted` usually means Health had no sample for that type in the lookback window
  (e.g. no cuff synced today), not a bug in the pipeline.
