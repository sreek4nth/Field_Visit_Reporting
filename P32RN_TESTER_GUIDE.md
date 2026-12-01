# Field Visit Reporting — Tester Guide (UAT)

Thank you for testing. This is a **test version**. Use **made-up data only**: no real patient, doctor or customer details.

- **App:** https://field-visit-uat.onrender.com
- **Test window:** __________ to __________
- **Send feedback to:** __________

> The test server sleeps when nobody uses it. The first time you open the app it can take **up to 1 minute**. Please wait.

## 1. Your account
You will receive a **private activation link** (executives) or a **private sign-in** (owner). Do not forward it to anyone.

**Executive (phone):**
1. Open the link on your **Android phone in Chrome**.
2. Set a password (at least 10 characters). Do **not** reuse a password you use anywhere else.
3. You should see "Your account is active". Sign in.
4. Install it: Chrome menu **⋮ → Add to Home screen / Install app**. From now on, open it from the home-screen icon.

**Owner (PC or phone):** sign in at the app link with the email and password you were given.

## 2. What to test — executive
1. **Record a visit:** pick a place, choose an outcome, add a short note (business details only), tap **Save Visit**.
   Allow location when the phone asks.
2. **Check My Visits** shows it with the right time and "Location captured".
3. **Without location:** if location is off or slow, the app offers **Retry location** or **Save without location**. Try both.
4. **Weak network:** if a save cannot be confirmed, tap **Retry save**. It must not create a duplicate visit.
5. Use it at real places during your day if you can (with fictional notes).

## 3. What to test — owner
1. **Reports → Today** shows the team's visits; numbers match what executives saved.
2. Try the **date range**, **executive** and **place type** filters.
3. **Download CSV** and open it; it should match the filtered list.
4. Open a visit to see its **detail**.
5. **Setup:** add a place, add an executive, deactivate a test executive and check they are signed out.

## 4. How to report a problem
Send to the feedback contact above:
- What you were doing and what you expected
- What happened (exact message if any)
- **Screenshot** (hide passwords, links and any real location)
- Phone model, and the date and time

## 5. Rules
- Fictional data only. No patient information in notes.
- Never share your password or activation link.
- This test server can be reset after UAT; do not rely on the data.
