# Sync Apple Health to Tracker

An iPhone Shortcut reads the Health samples you allow and sends them to the existing `health-import` Supabase function. The tracker’s Apple Health panel can open the shortcut, refresh the tracker, and show recent imports. It does not read Health directly. Sleep **score** is not imported; `sleep_time` is a bedtime, not a duration.

This guide describes the updated local function. It must be deployed separately before its new validation and import-history behavior is available; this guide does not deploy it. Use only your own Health data and tracker account.

## Before you start

- Check Health contains the measurements you want. A watch, scale, blood-pressure cuff, or another app may be needed for particular types; an iPhone alone does not guarantee any sample.
- Confirm the existing function at `https://ztxrnqmpbgkzqjzehgke.supabase.co/functions/v1/health-import` is configured for your account. Its server-side `HEALTH_USER_ID` must be your tracker user ID, and `HEALTH_IMPORT_SECRET` must be a long, random, private value. Keep `SUPABASE_SERVICE_ROLE_KEY` and all Supabase secret keys on the server; never put them in a Shortcut.
- The Shortcut must contain the same `HEALTH_IMPORT_SECRET`. Anyone with it can submit readings to the configured account. Keep the Shortcut private, protect your iPhone and backups, and do not share screenshots or exports containing it. If exposed, rotate it in the function’s secrets and update the Shortcut.
- **Gateway authentication.** The default Supabase JWT check rejects a publishable key alone. This standalone Shortcut relies on the function’s private import secret. For that setup, the deployment owner must review the handler, set a strong random secret, and configure `verify_jwt = false` **only for `health-import`**. The handler then checks the secret before accessing data. Anyone can reach its public URL. Leave other functions unchanged. If you keep JWT verification enabled, this Shortcut needs an additional valid, refreshed user JWT. A publishable key cannot replace it. See [Supabase’s authorization guide](https://supabase.com/docs/guides/functions/auth).
- **Deployment checklist.** In the correct Supabase project, update the `health-import` Edge Function using [the local handler](supabase/functions/health-import/index.ts). Confirm its secrets and gateway settings above. Before sending health data, test with an empty readings list. An incorrect secret should return 401 and the correct secret should return zero insertions. Do not test against a live project without authorization.

## 1. Create the Shortcut

In **Shortcuts** on iPhone, create a shortcut named exactly **Sync Health to Tracker**. The panel's Run Shortcut button relies on that name. The first run will ask for access to Health and the network; allow the required Health categories and the request to the Supabase host. The action labels and available units can vary by iOS version.

Build a list named `Readings` containing **Dictionary** objects. Start with an empty List and **Set Variable** `Readings`; each time a sample is available, use **Add to Variable** to append its Dictionary to `Readings`. Do not build JSON by inserting variables into a Text action: that can turn the list or numbers into strings.

### Single-value measurements

Start with one metric, such as weight, and verify it before adding the others. For each metric:

1. Add **Find Health Samples**, select its type, sort by **End Date**, latest first, and limit to one. An optional recent-date filter limits what is imported; without one the latest sample may be old. If there is no sample, omit this metric.
2. Inside **If** the result has a value, use **Get Details of Health Sample** to get its **Value** and **End Date**. Use that sample’s End Date, not the current date, for both fields below.
3. Format the End Date in the phone’s local time zone using custom format `yyyy-MM-dd` for `date`. For `t`, calculate the elapsed **seconds** between `1970-01-01 00:00:00 UTC` and the actual sample End Date with **Get Time Between Dates**, multiply by 1,000, and round to a whole number. Create the epoch as an absolute UTC date (for example, parse `1970-01-01T00:00:00Z`); do not enter local midnight in a non-UTC time zone. `t` is Unix **milliseconds**, not seconds. Apple describes the [Unix epoch](https://support.apple.com/guide/shortcuts/handling-timestamps-apdfb33b0e17/ios).
4. Add a **Dictionary** with `metric` (Text), `date` (Text), `t` (Number), and `v` (Number). Insert the actual variables and append this Dictionary to `Readings`. Extract a numeric value in the unit in the table; do not send unit text such as `kg` as part of the number. Check the Health value and converted number on the first run.

| Health type | `metric` | Numeric `v` to send |
|---|---|---|
| Weight | `weight` | kilograms; pounds ÷ 2.20462 |
| Heart Rate Variability SDNN | `hrv` | milliseconds |
| VO₂ Max | `vo2max` | mL/kg/min |
| Respiratory Rate | `resprate` | breaths/min |
| Resting Heart Rate | `restinghr` | beats/min |
| Body Fat Percentage | `bodyfat` | percentage points, e.g. `17.4` for 17.4%. If the extracted number is `0.174`, multiply by 100; if it is already `17.4`, do not multiply. |

### Blood pressure

One `bp` dictionary must contain **both** values from the same measurement: `metric`, `date`, and `t` as above, plus `sys` and `dia` as Numbers in mmHg. Do not pair the latest systolic and latest diastolic blindly. Only add the dictionary when you can verify the two samples belong to the same cuff measurement, using their matching sample time and source and inspecting Health as needed. If Shortcuts cannot establish an unambiguous pair, leave BP out and enter it manually. Never invent a missing value.

### Sleep bedtime

For `sleep_time`, find **Sleep Analysis** samples in an overnight window that includes the expected bedtime, and select the earliest appropriate sleep sample by **Start Date**. Use that sample’s Start Date for `date` and `t`, and format the same local time as `HH:mm` for Text field `v`. Sleep stages and in-bed samples can overlap, and naps or fragmented sleep can make the earliest sample misleading; inspect Health and omit it if the intended bedtime is unclear. A bedtime after midnight is assigned to that calendar date, so correct the date manually if you track it against the previous evening. The function keeps an existing bedtime rather than overwriting it.

## 2. Send the readings

The following is an example of the actual JSON structure, **not** text to paste with variable names substituted. The times shown are real Unix milliseconds: the weight sample is 17 June 2026 08:15 and bedtime is 16 June 2026 22:30, both in UTC+07:00. Your Shortcut must use its own sample dates and values.

```json
{
  "secret": "YOUR_PRIVATE_IMPORT_SECRET",
  "readings": [
    {"metric": "weight", "date": "2026-06-17", "t": 1781658900000, "v": 78.8},
    {"metric": "bp", "date": "2026-06-17", "t": 1781658900000, "sys": 121, "dia": 68},
    {"metric": "sleep_time", "date": "2026-06-16", "t": 1781623800000, "v": "22:30"}
  ]
}
```

1. Build the outer Dictionary with `secret` as Text and `readings` as the **array/list of dictionaries** from `Readings`. Use Dictionary/Set Dictionary Value actions and select the List variable as the value, preserving its list type. Check the resulting request: `readings` must be an array of objects, not quoted JSON, and the numbers must be numbers.
2. Add **Get Contents of URL**, URL `https://ztxrnqmpbgkzqjzehgke.supabase.co/functions/v1/health-import`, method **POST**, and headers `apikey` containing the project publishable key and `Content-Type` set to `application/json`. Set **Request Body** to **File** and select the outer Dictionary variable as the input; this passes the dynamic JSON object without typing its array into the action. Check that Shortcuts serializes it as the example above on your iOS version before relying on it. Apple explains [JSON dictionaries](https://support.apple.com/guide/shortcuts/intro-to-using-json-apd0f2e057df/ios) and [POST requests](https://support.apple.com/guide/shortcuts/request-your-first-api-apd58d46713f/ios).
3. Temporarily add **Show Result** for the response, then run the shortcut manually. Approve Health and network permissions. The response reports `inserted` and `skipped`; missing Health samples were never sent and are not counted as skipped. Duplicates and invalid readings can be skipped. Avoid displaying or sharing the request body because it contains your secret and health data.
4. Open the tracker, use the Apple Health panel’s **Refresh**, and check the actual day and card as well as recent imports. Re-run to check duplicates are skipped. Existing bedtime values are preserved. Remove interactive Show Result after testing if it interrupts the automation.

## 3. Schedule it

In **Shortcuts → Automation**, add a **Time of Day** automation for a convenient daily time, such as 7:00 AM, and choose **Run Immediately** (on older iOS versions, turn off **Ask Before Running**). Select **Sync Health to Tracker**, or add **Run Shortcut** and choose it. Run manually first to grant permissions. Test a scheduled run and check the tracker; phone lock state, permissions, network access, or action prompts can prevent unattended runs. See [Apple’s automation instructions](https://support.apple.com/guide/shortcuts/enable-or-disable-a-personal-automation-apd602971e63/ios).

## Troubleshooting

- **No sample:** Check that the type has data in Health, the filter includes it, and Shortcuts has read permission in Health’s data access settings. Sleep and other measurements depend on compatible sources and may arrive later.
- **401:** Distinguish a gateway JWT error from the function’s `unauthorized` response. Check the `apikey`/gateway configuration and the exact import secret respectively; never paste a service-role key into the phone.
- **400 or skipped values:** Check the body is a real JSON object with an array of dictionaries, a valid calendar date, whole epoch milliseconds, correctly converted numeric values, and both BP numbers. A skipped count may also mean a duplicate or existing bedtime.
- **409 or 500:** The import did not finish cleanly. Some earlier days may already have been processed; inspect the response counts and tracker, then retry after resolving the error. Do not assume a failure means nothing was saved.
- **No update in the tracker:** Check the correct account and date, refresh the Apple Health panel, and verify the response and deployed function version. Local code changes do not update the hosted function automatically.
