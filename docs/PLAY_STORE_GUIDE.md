# Publishing DocForge on Google Play (and earning from it)

> Policies, fees and API-level rules change often. Treat numbers here as of late 2026 and confirm in the Play Console help ("Play Console Help") before you pay or submit.

## 0. Be realistic about money
PDF / scanner / converter apps are one of the most crowded categories on Play. Most free utility apps earn very little; the ones that earn have good store listings, a few hundred thousand installs, or a paid tier people actually want. DocForge's real selling points are **privacy (nothing is uploaded), works offline, no watermark, no account, video compressor + scanner + PDF tools in one**. Lead with those. Plan for months, not days.

## 1. One-time setup
1. **Google Play Developer account**: https://play.google.com/console - one-time registration fee (US$25). You need a Google account, a government ID for identity verification, and a payment method. Use your real legal name (payouts go to it).
2. **Account type**: *Personal* is simplest. Organisation accounts need a D-U-N-S number and a business. **Personal accounts created after Nov 2023 must run a closed test with at least 12 testers for 14 days in a row before you can apply for production** (this was 20 testers before Dec 2024). Start recruiting testers (friends, family, classmates) early; they must opt in with the Google account they use on Play.
3. **Payments profile** (needed to earn): in Play Console add a merchant/payments profile with your bank account and tax information. Indian developers: provide PAN and GST details if you have them; Google may withhold tax per local rules; get an accountant's help for income-tax treatment.

## 2. Make the app Play-ready (one-time)
- **Change the app id before the first upload - it can never change later.** It is in `mobile/capacitor.config.json` (`appId`). It's currently `io.github.dhruvbharti6060.docforge`; use a domain you own if you have one (e.g. `com.yourname.docforge`).
- **Target API level**: Google requires new apps/updates to target a recent Android API level and raises the bar every August. The mobile project uses the latest Capacitor, which tracks this; still check the Console's "App content / Target API" message.
- **Icon and graphics**: 512x512 icon, 1024x500 feature graphic, 2-8 phone screenshots (take them from the running app).
- **Privacy policy URL** (mandatory): already hosted at `https://docforge-pearl.vercel.app/privacy.html`. Update it if you add ads or purchases.
- **Avoid the "wrapped website" rejection**: Play rejects apps that are just a web page. DocForge bundles all its code and works offline, and has real native-style features (camera scanning, file sharing). Mention these in the listing; do not make the app load your website.
- **Data safety form**: today the honest answers are "no data collected / no data shared". If you add AdMob or analytics this changes (ads SDKs collect device IDs).
- **Content rating** questionnaire (IARC): answer honestly; a utility app gets "Everyone".
- Target audience: **not** children (avoids extra Families-policy duties).

## 3. Build the signed bundle (.aab)
Google Play needs an Android App Bundle signed with an **upload key**.
1. Create the key once (keep the file + passwords safe; losing it means a painful reset):
   ```
   keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
   ```
2. In GitHub: repo → Settings → Secrets and variables → Actions → add `ANDROID_KEYSTORE_BASE64` (`base64 -w0 upload.jks`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`upload`), `ANDROID_KEY_PASSWORD`.
3. Actions → **Android Play Store bundle (AAB)** → *Run workflow*. Download `DocForge-play-SIGNED.aab` from the run's artifacts. Every run bumps `versionCode` automatically (needed for each update).
4. Enrol in **Play App Signing** (the Console proposes it on first upload; accept). Google then re-signs the app with its own key.
Never commit `upload.jks` to git.

## 4. Release path
1. Play Console → *Create app* (name "DocForge - PDF, Scan & Video Tools" or similar, free, app).
2. Fill the **App content** tasks (privacy policy, ads: none for now, app access: all features available, data safety, content rating, target audience, news/health declarations: no).
3. **Store listing**: short description (80 chars), full description, icon, feature graphic, screenshots, category *Productivity* (or *Tools*), contact email.
4. **Testing → Closed testing**: create a track, upload the `.aab`, add a tester list (email list / Google group), share the opt-in link. Keep 12+ testers opted in for 14 continuous days.
5. After 14 days: Dashboard → **Apply for production** → answer the questions → create a production release with the same (or newer) bundle → submit. First review can take days to a couple of weeks.
6. Later updates: bump nothing manually; re-run the workflow, upload the new `.aab` to production.

## 5. How to actually earn (pick one, add it before launch if you can)
| Model | How | Notes |
|---|---|---|
| **Free + one-time "Pro" unlock** (recommended) | Play Billing in-app purchase | Lock heavy extras (e.g. batch video compress, OCR, no daily limit). Fits a privacy-first brand; people trust no ads. |
| **Subscription** | Play Billing subscription | Only if you add ongoing value (cloud features). Hard to justify for an offline tool. |
| **Ads** | Google AdMob (`@capacitor-community/admob`) | Easy but pays little unless you have huge installs; hurts the "private" pitch; requires updating Data safety + privacy policy + a consent flow (GDPR/UMP). |
| **Paid app** | Set a price | Very few downloads in this category. |
Digital features unlocked inside the Android app **must** use Google Play Billing (Google keeps 15% of the first US$1M/year for most developers, 30% above; subscriptions 15%). For Capacitor, the simplest route is RevenueCat's Capacitor SDK (`@revenuecat/purchases-capacitor`), which handles Play Billing + receipts + a free tier.

## 6. Growth basics (this is where money comes from)
- **Store listing SEO**: use the words people search ("PDF scanner", "compress video", "merge PDF", "image to PDF") in the title/short description naturally; add a screenshot per headline feature.
- Ask early testers for honest ratings after production launch; reply to reviews.
- Post on r/androidapps, r/privacy, Product Hunt, Indian student groups; the "nothing is uploaded" angle is your story.
- Keep the web version (docforge-pearl.vercel.app) live: it ranks on Google and links to the Play listing.
- Ship small updates monthly; Play favours maintained apps.

## 7. Known limits to fix before charging money
- Video compression runs in WebAssembly on the phone: about 5x slower than real time on a laptop, slower on phones. Fine for short clips; set expectations in the listing, or later add a native FFmpeg plugin for speed.
- iOS: needs an Apple Developer Program account (US$99/year) and a Mac/CI signing setup before App Store release. The repo currently produces only a simulator build.
- The Android build is a WebView app; test on a few real phones (camera scan, saving/sharing files) before submitting. The save/share path (`@capacitor/filesystem` + `@capacitor/share`) has only been exercised in CI builds, not on devices.
