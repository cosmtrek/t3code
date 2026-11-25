import Constants from "expo-constants";

// Set by app.config.ts from the variant or the fork's T3CODE_APP_ICON.
const appIcon = Constants.expoConfig?.extra?.appIcon;

export const T3_CODE_BRAND_MARK_SOURCE =
  appIcon === "development"
    ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
    : appIcon === "nightly"
      ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
      : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
