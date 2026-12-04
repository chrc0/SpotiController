package com.spoticontroller.companion.p2p

import com.spoticontroller.companion.BuildConfig

/**
 * Watch peer identity used by Huawei Wear Engine P2P.
 * Values default from Gradle properties `WATCH_APP_PACKAGE` and `WATCH_APP_FINGERPRINT`.
 */
data class PeerConfig(
    val packageName: String = BuildConfig.WATCH_APP_PACKAGE,
    val fingerPrint: String = BuildConfig.WATCH_APP_FINGERPRINT
) {
    val isFingerPrintConfigured: Boolean
        get() = fingerPrint.isNotBlank()
}
