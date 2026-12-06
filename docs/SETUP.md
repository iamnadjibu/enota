# eNOTA Portal — setup and go-live checklist

This release moves every permission check into **Firestore Security Rules**.
The new website and the new rules must go live **together**: the old admin
site does not work with the new rules, and the new site expects them.

## 1. Go-live order (do these in one sitting)

1. Merge the pull request into `main`. GitHub Actions runs the rules tests,
   builds both sites and deploys hosting.
2. Deploy the database rules from a computer signed in to Firebase:

   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --only firestore:rules --project enotaportal
   ```

   (The GitHub deploy only publishes the website, not the rules.)
3. Open `https://enotaportal.web.app/admin/` and sign in with the owner
   account. You'll be asked to **verify the email** — open the link sent to
   the inbox, then press *I've verified*.
4. On the dashboard press **Claim Super Admin**. This works once, only for
   the owner email written in `firestore.rules`. After that, only Super
   Admins can approve or promote other admins.
5. Every other admin must also verify their email the next time they sign
   in (the site guides them).

## 2. Firebase console settings (recommended)

| Where | What | Why |
| --- | --- | --- |
| Authentication → Settings → Password policy | Require at least 8 characters, letters and numbers | Matches the site's own rule; blocks weak passwords created outside the site |
| Authentication → Settings → User actions | Turn on **Email enumeration protection** | Stops people discovering which emails have accounts |
| Authentication → Templates | Set the sender name to “eNOTA Portal” and customise the verification and reset emails | Fewer emails land in spam |

## 3. App Check with reCAPTCHA Enterprise (already in the code)

The site key `6LeBmjEuAAAAAJAoigq-XuCL4KLftR3ZpMxTHnzx` is wired into
`shared/lib/firebase.js`. Firebase verifies the tokens itself, so no backend
"assessment" code is needed. To switch it on:

1. Google Cloud console → Security → reCAPTCHA → this key → **Domains**:
   make sure `enotaportal.web.app` and `enotaportal.firebaseapp.com` are listed
   (add `localhost` only if you also want real tokens locally).
2. Firebase console → **App Check** → Apps → the web app → **reCAPTCHA
   Enterprise** → paste the site key → Save.
3. For local development, open the site on `localhost`, copy the
   *App Check debug token* printed in the browser console, and add it in
   App Check → Apps → ⋮ → **Manage debug tokens**.
4. Watch **App Check → APIs → metrics** for a few days. When almost all
   requests show as *verified*, press **Enforce** for Cloud Firestore,
   Authentication and Firebase AI Logic (in that order is fine).
   Do not enforce before deploying this version, or the old site breaks.

## 4. Gemini (Import marks with AI)

The admin site calls Gemini through **Firebase AI Logic**. Firebase keeps
the Gemini API key on Google's side, so **no API key goes in the code, the
repository or any prompt**.

1. Firebase console → **Build → AI Logic → Get started** → choose
   **Gemini Developer API** (free tier available). Firebase creates and
   manages the key for this project.
2. Optional: in Google AI Studio, check usage and quotas for the
   `enotaportal` project.
3. In the admin site open **Import marks (AI)**, upload a sheet and check
   the preview before saving.

Never paste a Gemini key into the front-end: anyone could copy it from the
browser. Using your own key would need a server (Cloud Functions with
Secret Manager, Blaze plan), which this project does not need.

## 5. Faculties and combined faculties

Filmmaking and Video Production, Photography and Graphic Design, and
Journalism and Communication are faculties with their own modules.
**Multimedia Production** is a combined faculty: its trainees take modules
with all three.

Set this up once in **Admin → Faculties**: edit each of the three faculties
and set *Also taught to a combined faculty* = **Multimedia Production**.
Then press **Re-sync links** so existing courses, marks and profiles follow
the new links (this also lets the Filmmaking admin add Filmmaking modules to
a Multimedia trainee's record).

A Multimedia trainee keeps **one** marks record; its transcript groups the
modules under the faculty that taught them.

### Importing marks with AI

Every row of an uploaded sheet is compared with all trainees already saved:

- **Same reg number, same name** → existing trainee: their missing courses are
  filled in (a Multimedia trainee in a Filmmaking sheet gets the modules added
  to their Multimedia record). No duplicate is created.
- **Same reg number, different name** → you choose: same person (keep or
  rename) or a different person (then correct the reg number).
- **Unknown or missing reg number, matching name** → you confirm whether it
  is that trainee or a new one. Nothing is matched by name automatically.
- **A course already has a different score** → both are shown and you choose
  which one is official.
- Nobody matching → a new trainee.

Saving stays blocked until every decision is made.

**Choosing what to import.** Pick the faculty (or *All faculties*, Super
Admin only) and tick the module(s) whose marks are in the file; the AI reads
only those modules and ignores every other column.

**Shared modules such as Final Project** are tagged to several faculties.
With *All faculties*, each trainee's mark goes to their own record: the
faculty column in the sheet is used when present; a Multimedia trainee's
Final Project goes to their Multimedia record; a trainee enrolled in two
separate faculties appears on two rows and gets one Final Project per
faculty. If a trainee is not in the database and the sheet has no faculty
for them, you choose the faculty before saving.

**New faculties** are asked, for every shared module, whether they will
have it (Admin → Faculties → Add faculty).

**Completion.** Set each faculty's *Required modules* in Admin → Faculties.
A trainee has completed a faculty when every required module has a mark and
the average of those modules is at least 50%. Multimedia Production requires
the required modules of the faculties it includes, plus its own extras.

## 6. Local development

```bash
npm run install:all
# in one terminal: Firestore + Auth emulators (needs Java 21)
npx --prefix tests/firestore-rules firebase emulators:start --only auth,firestore --project enotaportal
# in another: either site against the emulators
cd Public-site && VITE_USE_EMULATORS=true npx vite
cd admin-site  && VITE_USE_EMULATORS=true npx vite
```

Run the security-rules tests (needs Java 21; works on Windows, macOS and Linux):

```bash
npm ci --prefix tests/firestore-rules   # once; install:all does not include it
npm run test:rules
```

Keep the project on an internal drive. On a FAT32/exFAT USB drive `npm ci`
can take hours and fail with `ENOTEMPTY`.

## 7. Build

`npm run build` builds the admin site, the public site, and copies the admin
build into `Public-site/dist/admin` (what Firebase Hosting serves).
