import type { ConfigContext, ExpoConfig } from 'expo/config';

// app.json holds the config; this adds what can't live in a public repo.
// google-services.json (Firebase, for Android push) is gitignored: local
// builds read ./google-services.json, EAS builds the GOOGLE_SERVICES_JSON
// file variable.
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  android: {
    ...config.android,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? './google-services.json',
  },
});
