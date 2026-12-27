# Public project pages

`site/` contains the static project homepage, privacy policy, terms of service, shared
stylesheet and app icon. They provide the public URLs requested in Google's OAuth
Branding configuration. There is no JavaScript, external font service, analytics, form
submission or build dependency.

The pages describe the current implementation: local tasks, the three Calendar scopes,
optional server credential transfers, backups, retention, revocation and third-party
hosting. Keep them consistent when those behaviors change. They name the project's
maintainer and link to the GitHub profile and project issues for contact. The support
email selected in Google Cloud still needs to be a real address you monitor.

## Publish on GitHub

The pages are served by GitHub Pages at **`task-master.solarnexus.space`**. Only the DNS
record is in the homelab repository (`network/dns/manual_hosts.tf`, `task-master-site`, a
CNAME to `alexanderjacquot.github.io`): the homelab's own public routes are geoblocked,
which would refuse Google's reviewers and many visitors.

1. In [the GitHub repository settings](https://github.com/AlexanderJacquot/task-master/settings/pages),
   open **Pages → Build and deployment → Source** and select **GitHub Actions**.
2. Set the custom domain, in this order. A DNS record that exists before GitHub knows the
   domain lets someone else's Pages site claim it.
   1. Recommended: verify `solarnexus.space` in your GitHub **profile** settings → Pages. It
      gives a TXT record to add to the homelab's DNS and keep there.
   2. In the repository's **Settings → Pages → Custom domain**, enter
      `task-master.solarnexus.space` and save. No `CNAME` file is needed: GitHub ignores it
      when a workflow publishes the site.
   3. Create the CNAME record (merge the homelab change).
   4. When GitHub has issued the certificate (up to 24 hours), turn on **Enforce HTTPS**.
3. Push the `site/` directory and `.github/workflows/pages.yml` to `main` on GitHub. The
   **pages** workflow runs when those files change on `main`.
4. In GitHub **Actions → pages**, wait for the deployment to complete. If the workflow
   ran before Pages was enabled, rerun it or use **Run workflow** on `main`.
5. Open the pages below without logging in, and check the policy links on the homepage.

| Resource | Published URL |
| --- | --- |
| Homepage | `https://task-master.solarnexus.space/` |
| Privacy policy | `https://task-master.solarnexus.space/privacy.html` |
| Terms of service | `https://task-master.solarnexus.space/terms.html` |
| App icon | `https://task-master.solarnexus.space/assets/app-icon.png` |

The workflow uploads **only `site/`**. It uses the standard `github-pages` environment
and GitHub's Pages token permissions; no new secrets are needed. It is restricted to
`AlexanderJacquot/task-master` on `main` to avoid publishing from forks or other branches.
If you fork the project, update that restriction, the canonical URLs in the HTML and
the project/contact links before publishing your own copy.

The icon is the 128×128 PNG app artwork, also usable as an optional OAuth logo upload. Its
source is `apps/desktop/src-tauri/icons/128x128.png`; `assets/logo.svg` is a copy of
`apps/desktop/src/assets/brand/logo.svg` (ADR 039). The pages follow the app's clean theme
and the visitor's light or dark setting; `assets/board-light.png` and `board-dark.png` are
showcase screenshots (README "Build from source").

See [GitHub's custom Pages workflow documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

## Configure Google Branding

After the pages are live, copy the first three URLs into Google's corresponding
homepage, privacy-policy and terms fields. Add **`solarnexus.space`** (the domain itself, not
the subdomain) under **Authorized domains**, without a scheme or path. Set app name
**task-master** and your support/developer email, save, then return to **Audience → Publish
app**.

Completing those fields and switching to **In production** is separate from requesting
Google's verification. Personal-use clients can qualify for Google's review exemption.

## Verify the app with Google

This is for the OAuth client built into the official releases. Google needs DNS-level proof
that you own the domain, which is why the pages are not on `github.io`.

1. In [Google Search Console](https://search.google.com/search-console), add a **Domain**
   property (not a URL prefix) for `solarnexus.space`, signed in with a Google account that is
   an **Owner** of the Cloud project.
2. Add the TXT record it gives to `porkbun_extra_records` in the homelab repository
   (`subdomain = ""`), merge, then click **Verify**. Keep the record.
3. In Google Cloud **Branding**, set the URLs and the authorized domain above, then **Verify
   Branding** and **Publish branding**.
4. In **Data Access**, declare the three scopes the app requests
   ([list](google-calendar.md#2-advanced-use-your-own-google-cloud-oauth-client)).
5. In the **Verification Center**, request data access. Google asks why each sensitive scope is
   needed and why a narrower one is not enough, and for an unlisted YouTube video, in English,
   that shows the sign-in, the consent screen with the app name, the client ID in the browser's
   address bar, and what the app does with each scope. It says this can take up to 10 days, and
   may email questions.

See Google's [domain verification](https://support.google.com/cloud/answer/13804266) and
[sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
pages.

## Preview locally

No app server or Google credentials are needed:

```sh
python3 -m http.server 8080 --directory site --bind 127.0.0.1
```

Open `http://127.0.0.1:8080/`, `/privacy.html` and `/terms.html`. Check both your browser's
light and dark appearance and a narrow window. The public pages require no cookies or
authentication; GitHub Pages itself logs visitor IP addresses for security, as disclosed
in the privacy policy.
