# Job Search

A private tracker for job applications: who has your resume, who replied, what's still pending, and what needs a follow-up.

Everything runs on Vercel: the page (`index.html`), a few small API functions (`api/`), and an Upstash Redis database added from Vercel's Storage tab. You sign in with a 6-digit code sent to your email through Resend. Only the one email address you set can sign in, and the list syncs across your laptop and phone.

## One-time setup

### 1. Import the repo into Vercel
**Add New > Project**, pick `job-search`, and click **Deploy**. No build settings are needed. If the repo isn't listed, click **Adjust GitHub App Permissions** and give Vercel access to it.

### 2. Add the database
In the project, open **Storage** and connect an Upstash for Redis database (an existing one is fine). Vercel adds the connection settings for you. Every key the tracker writes starts with `jobsearch:`, so it never touches other data in a shared database.

### 3. Add two settings
**Settings > Environment Variables**, for all environments:

| Name | Value |
| --- | --- |
| `ALLOWED_EMAIL` | The email you'll sign in with |
| `RESEND_API_KEY` | An API key from resend.com > API Keys (sending access is enough) |
| `EMAIL_FROM` (optional) | For example `Job Search <hello@yourdomain.com>`, using a domain verified in Resend |

Without `EMAIL_FROM`, codes come from Resend's test sender (`onboarding@resend.dev`). That sender only delivers to the email address on your Resend account, so `ALLOWED_EMAIL` has to be that same address.

### 4. Redeploy
**Deployments > ⋯ > Redeploy** so the new settings apply. Open the site, enter your email, and type the code you receive.

## Using it
- **Add application** logs a new role. Only company and role are required.
- Change a status right from the list. Each change is dated and kept in the application's history.
- **Needs attention** shows next steps that are due or overdue, plus anything with no update for 14 days.
- **Export CSV** downloads everything as a spreadsheet file.
- **Preview with examples** (shown when the list is empty) fills the page with sample data that is never saved.
- Sign-in lasts 30 days per device. **Sign out** ends it on that device.

## Refresh from Gmail
**Refresh from Gmail** (on the Applications page) checks your Gmail for "thanks for applying" emails, so roles you applied to on LinkedIn, Indeed or an employer's site show up without typing them in.

- New confirmations are added as **Applied**, dated by the email, with the source and the email's subject in the notes. If the email doesn't name the role, it says "Role not stated in email"; open it and fill it in.
- If the role is already in your list as **Saved**, it moves to Applied instead of being added twice. Anything further along is left alone.
- Each email is only used once, so deleting an entry it created won't bring it back. The first refresh looks back 60 days; after that, it picks up from the last refresh.
- Gmail is opened read-only. Nothing is moved, labeled or marked as read.

### Connecting Gmail (one time)
1. Turn on 2-Step Verification for your Google account, then create an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (name it "Job Search").
2. In Vercel, **Settings > Environment Variables**, add:

   | Name | Value |
   | --- | --- |
   | `GMAIL_APP_PASSWORD` | The 16-character app password (spaces are fine) |
   | `GMAIL_ADDRESS` (optional) | The Gmail address to check. Defaults to `ALLOWED_EMAIL` |

3. Redeploy. To disconnect, delete the app password in your Google account.

## Discover
The **Discover** tab lists remote jobs that fit the search brief in `lib/discover.js`: e-commerce, digital commerce, merchandising, CRM and lifecycle roles, with extra weight for fashion, luxury, beauty and lifestyle brands, pay of $90K or more, and listings that mention your `TARGET_LOCATION`, if you set one. Engineering and junior roles, and listings limited to other regions, are left out.

- Sources: Remotive, Himalayas and Jobicy public job feeds, plus the Greenhouse, Lever or Ashby career boards of companies in **Companies I'm watching**. Every card links to its source, as their terms require.
- A Vercel Cron job runs the search every morning at 11:00 UTC. **Find new jobs** runs it on demand (at most every 10 minutes).
- **Approve** adds the job to Applications as Saved, with the posting link and a next step to apply. **Pass** hides it; it can be moved back. Applying itself happens on the employer's site.
- To favor jobs open to a particular place, add `TARGET_LOCATION` in Vercel (for example `Texas`). Matching listings get a boost and a filter of their own. Every location label comes from the listing's own text, so "unconfirmed" means the listing doesn't say; check with the employer before applying.
- To fit a different field, edit the role, industry and pay rules at the top of `lib/discover.js`.

## Security notes
- A code expires after 10 minutes and allows 5 wrong tries. At most 5 codes can be requested every 15 minutes.
- Codes are only ever sent to `ALLOWED_EMAIL`. Any other address gets the same on-screen response but no email.
- The session lives in a secure, HTTP-only cookie, and every API call checks it.

## Files
| File | What it is |
| --- | --- |
| `index.html` | The page: layout, charts and logic |
| `api/auth.js` | Send code, verify code, sign out, check session |
| `api/applications.js` | List, save and delete applications |
| `api/inbox.js` | Refresh from Gmail |
| `api/discover.js` | Discover matches, watchlist and the daily search |
| `lib/core.js` | Shared helpers: database, sessions, email, data cleanup |
| `lib/inbox.js` | Reads Gmail and picks out application confirmations |
| `vercel.json` | Hosting headers (keeps it out of search engines) |

## License
[MIT](LICENSE)
