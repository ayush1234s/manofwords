# Man of Words

A private daily check-in app built with React, Vite, Firebase Authentication, and Cloud Firestore.

## Run locally

```sh
npm install
npm run dev
```

## Firebase setup

1. Enable Email/Password, Google, and Phone providers in Firebase Authentication.
   For Phone, open **Authentication → Sign-in method**, enable the Phone provider,
   and confirm your app's domains are listed under **Authentication → Settings → Authorized domains**.
   Configure the SMS region policy in Firebase so messages can be sent to the countries you support.
2. Create the default Cloud Firestore database.
3. Use a Firebase project matching the configuration in `src/firebase.js`.
4. Enable Cloud Storage and deploy the Firestore rules, Storage rules, and account-deletion functions:

   ```sh
   firebase deploy --only firestore:rules,storage,functions
   ```

The scheduled account-deletion function requires Firebase's Blaze (pay-as-you-go) plan. It checks for expired deletion requests hourly, then deletes the Firebase Authentication account and its Firestore profile/check-ins. A deletion request can be cancelled during the seven-day grace period.

Profile photo uploads are stored privately until approved. To enable the in-app image review queue, assign trusted reviewer accounts the Firebase Authentication custom claim `admin: true` using the Firebase Admin SDK in a trusted environment; never set this claim from the client. Reviewers will see an **Image reviews** option in their profile menu after signing in again. Approved images replace the profile photo; rejected images can be resubmitted.

Phone sign-in sends an SMS after the user enters a phone number in international format
(for example, `+14155552671`) and completes Firebase's reCAPTCHA verification. The user
enters the received code in the verification dialog to sign in or create an account.
Firebase may require billing to send SMS messages; review the current Firebase Authentication
pricing and SMS region policy for your project.

Account deletion is disabled in the client by default. After deploying the functions to a Blaze project, set `VITE_ACCOUNT_DELETION_ENABLED=true` in the Vite environment before building or starting the app.

User profile data and check-ins are restricted to the authenticated account by `firestore.rules`. Profile displays a permanent six-character ID reserved in the `accountIds` collection; it does not expose the Firebase Authentication UID.
