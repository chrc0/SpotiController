package com.spoticontroller.companion.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import com.spoticontroller.companion.BuildConfig
import com.spoticontroller.companion.MainActivity
import com.spoticontroller.companion.auth.EncryptedPrefsTokenStore
import com.spoticontroller.companion.auth.SpotifyAuthManager
import com.spoticontroller.companion.p2p.HuaweiWearEngineTransport
import com.spoticontroller.companion.p2p.P2pProtocol
import com.spoticontroller.companion.p2p.P2pTransport
import com.spoticontroller.companion.p2p.PeerConfig
import com.spoticontroller.companion.spotify.SpotifyApiClient
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

data class BridgeStatus(
    val isRunning: Boolean,
    val detail: String,
)

/**
 * Foreground service bridging Huawei Wear Engine P2P messages from the Watch GT 5
 * to [P2pProtocol] and [SpotifyApiClient] on a dedicated background executor.
 */
class SpotiBridgeService : Service() {

    private val requestExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile
    private var isDestroyed = false

    private var transport: P2pTransport? = null

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopBridge()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val started = startForegroundCompat(buildNotification("Listening for Watch GT 5 commands"))
        if (!started) {
            stopSelf()
            return START_NOT_STICKY
        }

        startBridge()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        isDestroyed = true
        stopBridge()
        requestExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun startForegroundCompat(notification: Notification): Boolean =
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (err: SecurityException) {
            Log.e(TAG, "Failed to start foreground service", err)
            updateStatus(BridgeStatus(isRunning = false, detail = "Foreground permission error: ${err.message}"))
            false
        }

    private fun startBridge() {
        runCatching { transport?.stopListening() }

        val clientId = getConfiguredClientId(this)
        val tokenStore = EncryptedPrefsTokenStore(this)
        val authManager = SpotifyAuthManager(
            clientId = clientId,
            redirectUri = BuildConfig.SPOTIFY_REDIRECT_URI,
            tokenStore = tokenStore,
        )
        val apiClient = SpotifyApiClient(tokenProvider = authManager)
        val protocol = P2pProtocol(apiClient)
        val peerConfig = PeerConfig()
        val p2p = HuaweiWearEngineTransport(this, peerConfig)
        transport = p2p

        val initialNote = if (BuildConfig.DEBUG && !peerConfig.isFingerPrintConfigured) {
            "Listening (warning: WATCH_APP_FINGERPRINT is blank)"
        } else {
            "Connecting to Wear Engine..."
        }
        updateStatus(BridgeStatus(isRunning = true, detail = initialNote))

        runCatching {
            p2p.startListening(
                onMessage = { deviceId, payload ->
                    if (isDestroyed || requestExecutor.isShutdown) return@startListening
                    try {
                        requestExecutor.execute {
                            if (isDestroyed) return@execute
                            val responseJson = runCatching {
                                protocol.handleRequest(payload)
                            }.getOrElse { err ->
                                Log.e(TAG, "Unhandled error processing P2P request", err)
                                """{"ok":false,"error":"${P2pProtocol.ERROR_SPOTIFY_ERROR}"}"""
                            }
                            p2p.sendMessage(deviceId, responseJson) { sendResult ->
                                sendResult.fold(
                                    onSuccess = {
                                        if (!isDestroyed) {
                                            updateStatus(
                                                BridgeStatus(
                                                    isRunning = true,
                                                    detail = "Connected to $deviceId — reply sent",
                                                )
                                            )
                                        }
                                    },
                                    onFailure = { err ->
                                        Log.w(TAG, "Failed to send P2P reply to $deviceId", err)
                                        if (!isDestroyed) {
                                            updateStatus(
                                                BridgeStatus(
                                                    isRunning = true,
                                                    detail = "Reply failed: ${err.message ?: "unknown"}",
                                                )
                                            )
                                        }
                                    },
                                )
                            }
                        }
                    } catch (err: RejectedExecutionException) {
                        Log.w(TAG, "Ignored incoming message after executor shutdown", err)
                    }
                },
                onError = { err ->
                    Log.w(TAG, "Wear Engine listener reported error", err)
                    if (!isDestroyed) {
                        updateStatus(
                            BridgeStatus(
                                isRunning = true,
                                detail = "Wear Engine waiting: ${err.message ?: err::class.java.simpleName}",
                            )
                        )
                    }
                },
            )
            updateStatus(
                BridgeStatus(
                    isRunning = true,
                    detail = if (BuildConfig.DEBUG && !peerConfig.isFingerPrintConfigured) {
                        "Listening (warning: WATCH_APP_FINGERPRINT blank)"
                    } else {
                        "Listening for Watch GT 5"
                    },
                )
            )
        }.onFailure { err ->
            Log.e(TAG, "Wear Engine unavailable", err)
            updateStatus(
                BridgeStatus(
                    isRunning = true,
                    detail = "Wear Engine unavailable: ${err.message ?: err::class.java.simpleName}",
                )
            )
        }
    }

    private fun stopBridge() {
        runCatching { transport?.stopListening() }
        transport = null
        updateStatus(BridgeStatus(isRunning = false, detail = "Stopped"))
    }

    private fun ensureNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val existing = manager.getNotificationChannel(CHANNEL_ID)
        if (existing != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "SpotiController Watch Bridge",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps the Spotify P2P bridge active for Huawei Watch GT 5."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(contentText: String): Notification {
        val openAppIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, SpotiBridgeService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("SpotiController Bridge")
            .setContentText(contentText)
            .setOngoing(true)
            .setContentIntent(openAppIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopIntent)
            .build()
    }

    companion object {
        private const val TAG = "SpotiBridgeService"
        private const val CHANNEL_ID = "spoticontroller_bridge_channel"
        private const val NOTIFICATION_ID = 1001

        const val ACTION_START = "com.spoticontroller.companion.action.START_BRIDGE"
        const val ACTION_STOP = "com.spoticontroller.companion.action.STOP_BRIDGE"

        private const val PREFS_NAME = "spoticontroller_companion_prefs"
        private const val KEY_SPOTIFY_CLIENT_ID = "spotify_client_id"

        @Volatile
        var currentStatus: BridgeStatus = BridgeStatus(isRunning = false, detail = "Stopped")
            private set

        private val statusListeners = CopyOnWriteArraySet<(BridgeStatus) -> Unit>()

        fun addStatusListener(listener: (BridgeStatus) -> Unit) {
            statusListeners.add(listener)
            listener(currentStatus)
        }

        fun removeStatusListener(listener: (BridgeStatus) -> Unit) {
            statusListeners.remove(listener)
        }

        private fun updateStatus(status: BridgeStatus) {
            currentStatus = status
            statusListeners.forEach { listener ->
                runCatching { listener(status) }
            }
        }

        fun getConfiguredClientId(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val saved = prefs.getString(KEY_SPOTIFY_CLIENT_ID, null)?.trim()
            return if (!saved.isNullOrBlank()) saved else BuildConfig.SPOTIFY_CLIENT_ID.trim()
        }

        fun saveConfiguredClientId(context: Context, clientId: String) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_SPOTIFY_CLIENT_ID, clientId.trim()).apply()
        }
    }
}
