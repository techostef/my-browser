import { NativeModules } from "react-native";

// Native AppConfig.adsDisabled is true only for debug-signed builds (debug, or
// release with -PuseDebugSigning=true). Missing module => ads stay ON (Play-safe).
export const ADS_ENABLED: boolean = !(NativeModules.AppConfig?.adsDisabled === true);
