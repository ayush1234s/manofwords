# Man of Words

A private daily check-in app built with React, Vite, Firebase Authentication, and Cloud Firestore.

## Run locally

```sh
npm install
npm run dev
```

## Firebase setup

1. Enable Email/Password and Google providers in Firebase Authentication.
2. Create the default Cloud Firestore database.
3. Use a Firebase project matching the configuration in `src/firebase.js`.
4. Deploy the Firestore rules and account-deletion functions:

   ```sh
   firebase deploy --only firestore:rules,functions
   ```

The scheduled account-deletion function requires Firebase's Blaze (pay-as-you-go) plan. It checks for expired deletion requests hourly, then deletes the Firebase Authentication account and its Firestore profile/check-ins. A deletion request can be cancelled during the seven-day grace period.

Account deletion is disabled in the client by default. After deploying the functions to a Blaze project, set `VITE_ACCOUNT_DELETION_ENABLED=true` in the Vite environment before building or starting the app.

User profile data and check-ins are restricted to the authenticated account by `firestore.rules`. Profile displays a permanent six-character ID reserved in the `accountIds` collection; it does not expose the Firebase Authentication UID.
