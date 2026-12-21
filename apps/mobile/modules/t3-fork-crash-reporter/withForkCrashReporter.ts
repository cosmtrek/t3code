import type { ExpoConfig } from "expo/config";
import { AndroidConfig, withAndroidManifest, withStringsXml } from "expo/config-plugins";

export function withForkCrashReporter(config: ExpoConfig, variant: string): ExpoConfig {
  const withVariantResource = withStringsXml(config, (mod) => {
    mod.modResults = AndroidConfig.Strings.setStringItem(
      [{ $: { name: "t3_fork_crash_reporter_variant", translatable: "false" }, _: variant }],
      mod.modResults,
    );
    return mod;
  });
  return withAndroidManifest(withVariantResource, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      application,
      "expo.modules.t3forkcrashreporter.VARIANT",
      variant,
    );
    return mod;
  });
}
