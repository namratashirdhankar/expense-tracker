const base = require('./app.json').expo;
const googleScheme = process.env.GOOGLE_IOS_URL_SCHEME;
module.exports = {
  ...base,
  name: 'ExpenseBuddy',
  slug: 'expensebuddy',
  ios: { ...base.ios, bundleIdentifier: process.env.IOS_BUNDLE_IDENTIFIER || 'com.expensebuddy.mobile' },
  android: { ...base.android, package: process.env.ANDROID_PACKAGE || 'com.expensebuddy.mobile' },
  plugins: [
    'expo-secure-store',
    ...(googleScheme ? [['@react-native-google-signin/google-signin', { iosUrlScheme: googleScheme }]] : ['@react-native-google-signin/google-signin']),
  ],
};
