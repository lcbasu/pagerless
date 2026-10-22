/** Dev account used when FAKE_TWILIO_ACCOUNTS is unset. Not a secret: it only works against this fake. */
export const DEV_ACCOUNT_SID = `AC${"0".repeat(31)}1`;
export const DEV_AUTH_TOKEN = "fake-twilio-dev-token";
/** Caller ID the seed configures for Maya's call channel (Twilio's magic test "From" number). */
export const DEV_FROM_NUMBER = "+15005550006";
