# Connecting Google Calendar

Official builds of task-master include a built-in Desktop OAuth client for 1-click
**Connect Google Calendar** sign-in. Your calendar data only ever goes directly between
your devices (or your own sync server) and Google. If you build from source or prefer
your own Google Cloud project, expand **Advanced: use your own Google Cloud OAuth client**
in Settings → Calendar and follow the manual steps below.
Design: `docs/adr/014-google-calendar-sync.md`.

## 1. Quick connect (official builds)

Open **Settings → Calendar**, choose **Google Calendar**, and click **Connect Google
Calendar**. Your browser opens Google's sign-in and asks for least-privilege access:

- create a calendar named **task-master** and manage the events in it,
- see the list of your calendars and read their events.

Once you approve, Settings → Calendar displays **Google Calendar** with your connected
Google email, and the first sync starts a few seconds later.

## 2. Advanced: use your own Google Cloud OAuth client

Source builds without `TM_GOOGLE_CLIENT_ID` / `TM_GOOGLE_CLIENT_SECRET` (and anyone who
prefers their own credentials) can create a personal Desktop OAuth client in Google Cloud:

1. Open <https://console.cloud.google.com/> and create a project (e.g. "task-master").
2. **APIs & Services → Library**: search for "Google Calendar API" and click **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"):
   - **Branding:** app name "task-master"; your Google account email as support and
     developer contact. Use the homepage, privacy policy and terms URLs below, after
     Add the pages' domain to **Authorized domains**.
     A logo is optional; `site/assets/app-icon.png` is available if you want one.
   - **Audience:** user type **External**. While Testing, add your Google address as
     a test user.
   - **Data Access:** declare the scopes below. The app requests these at sign-in too.
   - **Audience → Publishing status → Publish app → In production.** If Publish app
     is disabled with "complete your configuration on the Branding page", save the
     required homepage, policy links and authorized domain in Branding first.
   - **Production status and verification are separate.** Google documents a personal-use
     exemption from review, so a personal client can remain unverified and display an
     "unverified app" warning. Displaying verified branding or making the integration
     publicly available may require Google's branding and sensitive-scope review.
     For that, the pages must be on a domain you own and have verified
     ([how](github-pages.md#verify-the-app-with-google)).
     In Testing, Calendar authorizations and refresh tokens expire after seven days.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type
   **Desktop app**. Copy the **client ID** and **client secret**.

Branding values using the project's published pages:

| Google field | Value |
| --- | --- |
| Application home page | `https://task-master.solarnexus.space/` |
| Application privacy policy link | `https://task-master.solarnexus.space/privacy.html` |
| Application terms of service link | `https://task-master.solarnexus.space/terms.html` |
| Authorized domain | `solarnexus.space` |

If you publish the pages from your own fork or domain ([how](github-pages.md)), use
those URLs and that domain instead.

Scopes to add under **Data Access**:

- `https://www.googleapis.com/auth/calendar.app.created`
- `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
- `https://www.googleapis.com/auth/calendar.events.readonly`

References: [Google's Branding requirements](https://support.google.com/cloud/answer/15549049),
[personal-use verification exception](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification#personal-use),
and [publishing status and token expiry](https://support.google.com/cloud/answer/15549945).

## 3. Connect a custom client in task-master

In Settings → Calendar, expand **Advanced: use your own Google Cloud OAuth client** (already
open in source builds), paste the client ID and secret, then click **Connect Google
Calendar**. Your browser opens Google's sign-in. On the "Google hasn't verified this app"
warning, choose **Advanced → Go to task-master (unsafe)**, then allow access. The tab then
shows your connected Google account and the first sync starts a few seconds later.

## 4. Using it

- Time blocks appear in the **task-master** calendar as events. Done ones get a ✓.
  Planned days appear as all-day events, which do not mark you as busy.
- Due dates appear as separate all-day **Due: Task name** events, also marked as free.
  A task planned for Monday and due Friday has a plan on Monday and a deadline on Friday,
  even if it also has time blocks. Completed tasks' deadlines get a ✓.
  Changing or clearing a due date updates or removes its deadline event.
- Meetings appear with the **Shows as** and **Visibility** set on the meeting page: busy,
  tentative (Google's "tentative" status) or free, and private or visible (the
  calendar's default visibility). Changing them in Google Calendar changes the meeting.
- Events of your other calendars that are tentative (or that you answered "maybe") are
  drawn with a dotted edge, free ones (or ones you declined) lighter, and private ones
  with a padlock.
- Moving, resizing or deleting those events in Google Calendar changes the block or plan
  in the app. Moving a deadline changes the due date; deleting it clears the due date.
  These changes can be undone in the app. If both sides changed since the last sync,
  the app's version wins.
- New events are created for dates from the last 30 days onward. Events already synced
  stay in sync regardless of their date.
- In Settings → Calendar, tick the calendars whose events should show in the Calendar view
  (your primary calendar is ticked at first). They are read-only in the app.
- Sync runs every 5 minutes, a few seconds after you change something, and on **Sync now**.

## Run Calendar on your server

After joining a task-master sync server, Settings → Calendar offers **Where sync runs:
This device / Sync server (`<host>`)**. Choosing the sync server transfers your OAuth
credentials (including the built-in client's ID and secret when using 1-click sign-in, so
self-hosted servers need no build secrets) and keeps syncing while your computer is closed,
delivering events to the iPhone & Android apps and widgets. Choosing **This device** waits
for the server worker to finish and hands ownership back. Existing events are relinked, not
copied. See [server setup](server.md#google-calendar-on-the-server) for credential storage,
leases and recovery.

You can disconnect directly from the sync server in one step (**Disconnect… → Stop &
disconnect**). If you disconnect from your sync server in **Settings → Sync** while
Calendar is connected, Calendar sync pauses safely instead of running unleased; Settings →
Calendar then offers **Resume on this device** or **Disconnect**.

## Troubleshooting

- **"To publish your app, you must complete your configuration on the Branding page"**:
  complete and save the public homepage and policy URLs and authorized domain, along
  with the app name, support email and developer contact. Return to Audience to publish.
- **Brand verification rejects domain ownership**: a repository URL on `github.com`
  cannot establish your ownership of that domain. Google's formal OAuth domain
  verification requires a domain you can verify through DNS. See [project pages](github-pages.md).
- **"calendar sign-in needed: invalid_grant"**: the sign-in expired or was revoked (or the
  consent screen is still in "Testing"). Disconnect and connect again.
- **"access_denied"** at sign-in: your address is not a test user, or you declined.
- The secret lives in `config.json` in the app's config folder, readable only by you.
  Disconnecting removes the token (the client ID and secret are kept for reconnecting).
