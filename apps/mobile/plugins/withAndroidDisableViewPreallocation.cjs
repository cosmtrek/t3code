const { withMainApplication } = require("expo/config-plugins");

// RN 0.88.1 Fabric Android view preallocation races flatten/unflatten and can leave a null-view
// ViewState that crashes SurfaceMountingManager.removeViewAt, tearing down ReactHost to a blank screen.
const FEATURE_FLAG_IMPORTS = [
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsProvider",
];

const FEATURE_FLAG_OVERRIDE_BLOCK = `
    // Avoid RN 0.88.1 Fabric view preallocation race with flatten/unflatten.
    val baseFeatureFlags: ReactNativeFeatureFlagsProvider = when (DefaultNewArchitectureEntryPoint.releaseLevel) {
      ReleaseLevel.EXPERIMENTAL -> ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android()
      ReleaseLevel.CANARY -> ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android()
      ReleaseLevel.STABLE -> ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android()
    }
    ReactNativeFeatureFlags.dangerouslyForceOverride(
      object : ReactNativeFeatureFlagsProvider by baseFeatureFlags {
        override fun disableViewPreallocationAndroid(): Boolean = true
      },
    )`;

function insertAfter(contents, anchor, insertion, description) {
  const index = contents.indexOf(anchor);
  if (index === -1) {
    throw new Error(
      `withAndroidDisableViewPreallocation: could not find ${description} in MainApplication — the Expo template changed; update the plugin anchors.`,
    );
  }
  const end = index + anchor.length;
  return contents.slice(0, end) + insertion + contents.slice(end);
}

function addImport(contents, importLine) {
  if (contents.includes(importLine)) {
    return contents;
  }
  return insertAfter(
    contents,
    "import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint",
    `\n${importLine}`,
    "the DefaultNewArchitectureEntryPoint import",
  );
}

function patchMainApplication(contents) {
  let next = contents;
  for (const importLine of FEATURE_FLAG_IMPORTS) {
    next = addImport(next, importLine);
  }
  if (!next.includes("override fun disableViewPreallocationAndroid(): Boolean = true")) {
    next = insertAfter(
      next,
      "loadReactNative(this)",
      FEATURE_FLAG_OVERRIDE_BLOCK,
      "the loadReactNative(this) call",
    );
  }
  return next;
}

module.exports = function withAndroidDisableViewPreallocation(config) {
  return withMainApplication(config, (nextConfig) => {
    if (nextConfig.modResults.language !== "kt") {
      throw new Error(
        `withAndroidDisableViewPreallocation: expected Kotlin MainApplication, got ${nextConfig.modResults.language}.`,
      );
    }
    nextConfig.modResults.contents = patchMainApplication(nextConfig.modResults.contents);
    return nextConfig;
  });
};
module.exports.patchMainApplication = patchMainApplication;
