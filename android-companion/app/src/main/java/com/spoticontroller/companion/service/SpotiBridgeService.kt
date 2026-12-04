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
 * Pure-Kotlin coordinator linking [P2pTransport], [P2pProtocol], background request execution,
 * and [BridgeStatus] transitions so status/error lifecycle can be unit-tested on the JVM.
 */
internal class BridgeSession(
    private val transport: P2pTransport,
    private val protocol: P2pProtocol,
    private val executor: ExecutorService,
    private val isDebugBuild: Boolean,
    private val isFingerPrintConfigured: Boolean,
    private val onStatusChanged: (BridgeStatus) -> Unit,
    private val errorLogger: (String, Throwable) -> Unit = { _, _ -> },
) {
    @Volatile
    private var stopped = false

    fun start() {
        stopped = false
        onStatusChanged(BridgeStatus(isRunning = true, detail = STATUS_CONNECTING))

        runCatching {
            transport.startListening(
                onMessage = { deviceId, payload ->
                    if (stopped || executor.isShutdown) return@startListening
                    try {
                        executor.execute {
                            if (stopped) return@execute
                            val responseJson = runCatching {
                                protocol.handleRequest(payload)
                            }.getOrElse { err ->
                                errorLogger("Unhandled error processing P2P request", err)
                                """{"ok":false,"error":"${P2pProtocol.ERROR_SPOTIFY_ERROR}"}"""
                            }
                            transport.sendMessage(deviceId, responseJson) { sendResult ->
                                sendResult.fold(
                                    onSuccess = {
                                        if (!stopped) {
                                            onStatusChanged(
                                                BridgeStatus(
                                                    isRunning = true,
                                                    detail = "Connected to $deviceId — reply sent",
                                                )
                                            )
                                        }
                                    },
                                    onFailure = { err ->
                                        errorLogger("Failed to send P2P reply to $deviceId", err)
                                        if (!stopped) {
                                            onStatusChanged(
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
                        errorLogger("Ignored incoming message after executor shutdown", err)
                    }
                },
                onError = { err ->
                    errorLogger("Wear Engine listener reported error", err)
                    if (!stopped) {
                        onStatusChanged(
                            BridgeStatus(
                                isRunning = true,
                                detail = "Wear Engine waiting: ${err.message ?: err::class.java.simpleName}",
                            )
                        )
                    }
                },
                onReady = {
                    if (!stopped) {
                        val readyDetail = if (isDebugBuild && !isFingerPrintConfigured) {
                            "$STATUS_LISTENING (warning: WATCH_APP_FINGERPRINT blank)"
                        } else {
                            STATUS_LISTENING
                        }
                        onStatusChanged(BridgeStatus(isRunning = true, detail = readyDetail))
                    }
                },
            )
        }.onFailure { err ->
            errorLogger("Wear Engine unavailable", err)
            if (!stopped) {
                onStatusChanged(
                    BridgeStatus(
                        isRunning = true,
                        detail = "Wear Engine unavailable: ${err.message ?: err::class.java.simpleName}",
                    )
                )
            }
        }
    }

    fun stop() {
        stopped = true
        runCatching { transport.stopListening() }
        onStatusChanged(BridgeStatus(isRunning = false, detail = STATUS_STOPPED))
    }

    companion object {
        const val STATUS_CONNECTING = "Connecting to Wear Engine..."
        const val STATUS_LISTENING = "Listening for Watch GT 5"
        const val STATUS_STOPPED = "Stopped"
    }
}

/**
 * Foreground service bridging Huawei Wear Engine P2P messages from the Watch GT 5
 * to [P2pProtocol] and [SpotifyApiClient] on a dedicated background executor.
 */
class SpotiBridgeService : Service() {

    private val requestExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var activeSession: BridgeSession? = null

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

    override fun onTimeout(startId: Int) {
        Log.w(TAG, "Foreground service timeout reached for startId=$startId; stopping gracefully")
        stopBridge()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf(startId)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "Foreground service timeout reached for startId=$startId type=$fgsType; stopping gracefully")
        stopBridge()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf(startId)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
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
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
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
        activeSession?.stop()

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

        val session = BridgeSession(
            transport = p2p,
            protocol = protocol,
            executor = requestExecutor,
            isDebugBuild = BuildConfig.DEBUG,
            isFingerPrintConfigured = peerConfig.isFingerPrintConfigured,
            onStatusChanged = ::updateStatus,
            errorLogger = { msg, err -> Log.w(TAG, msg, err) },
        )
        activeSession = session
        session.start()
    }

    private fun stopBridge() {
        activeSession?.stop()
        activeSession = null
        updateStatus(BridgeStatus(isRunning = false, detail = BridgeSession.STATUS_STOPPED))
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
        var currentStatus: BridgeStatus = BridgeStatus(isRunning = false, detail = BridgeSession.STATUS_STOPPED)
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
