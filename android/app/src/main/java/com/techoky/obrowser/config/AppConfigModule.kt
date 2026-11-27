package com.techoky.obrowser.config

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.techoky.obrowser.BuildConfig

/** Build-time flags exposed synchronously to JS as NativeModules.AppConfig. */
class AppConfigModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "AppConfig"

  override fun getConstants(): Map<String, Any> =
    mapOf("adsDisabled" to BuildConfig.ADS_DISABLED)
}
