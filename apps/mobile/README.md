# ExpenseBuddy mobile

Expo / React Native app for Android and iOS. The app has email/password registration and sign-in, Google sign-in, and sign-out. Its bearer session is stored in the device's secure storage. Each API account has separate categories and transactions. Existing demo-account data is not automatically transferred.

## API setup

Start PostgreSQL and set `DATABASE_URL` as described in the root README. Apply the updated Prisma schema using `npm run db:push` (review any Prisma warnings before accepting), then start the API with `npm run dev:api`. The API requires an authenticated session for account data. API deployments must use HTTPS; terminate TLS at a trusted reverse proxy and configure the mobile URL as HTTPS. Use a local-only development network for HTTP testing. The existing web app has not been updated for authentication and cannot access protected API data yet.

For Google sign-in, set `GOOGLE_WEB_CLIENT_ID` on the API to your Google OAuth **Web application** client ID. Google ID tokens are verified server-side, including audience and verified email. A Google account is not automatically linked to an existing email/password account; it must use the original sign-in method. A password reset and account linking flow are not implemented.

## Mobile setup

1. Run `npm install` in `apps/mobile`.
2. Configure environment variables before building and starting Expo:
   - `EXPO_PUBLIC_API_URL`: the API HTTPS URL (for a development emulator, `http://10.0.2.2:4000` points to the host). A real phone cannot use the host's `localhost`.
   - `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`: the same Google Web application client ID configured on the API. Client IDs are public; never put a client secret in the app.
   - `GOOGLE_IOS_URL_SCHEME`: the reversed client ID of your Google iOS OAuth client (for example, `com.googleusercontent.apps.…`). This is required at iOS native build time.
   - Optional `IOS_BUNDLE_IDENTIFIER` and `ANDROID_PACKAGE`: the app identifiers registered in Google Cloud; defaults are `com.expensebuddy.mobile`. The Android OAuth client must match the package and signing certificate SHA-1; the iOS OAuth client must match the bundle ID.
3. Google Sign-In uses native code and **does not work in Expo Go**. Build a development client with `npx expo run:android` or `npx expo run:ios`, then run `npx expo start --dev-client`. Local iOS builds require macOS and Xcode. Native platform toolchains or a cloud build service are required. Rebuild the native app after changing client IDs or native configuration.

For local physical-device testing, use your computer's LAN IP and ensure both devices share a trusted network. Android/iOS can restrict cleartext HTTP in native builds; HTTPS is recommended. Release builds refuse non-HTTPS API sign-in.

Chat messages are held in memory; successfully submitted transactions are stored by the API. Review, Friends, and Categories display existing API data; friend and category management on mobile is not implemented yet. The API's rate limiting is process-local and needs a shared backing store and production hardening for multi-instance deployment.
