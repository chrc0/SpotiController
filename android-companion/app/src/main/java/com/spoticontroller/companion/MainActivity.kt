package com.spoticontroller.companion

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.huawei.wearengine.HiWear
import com.huawei.wearengine.auth.AuthCallback
import com.huawei.wearengine.auth.Permission
import com.spoticontroller.companion.auth.EncryptedPrefsTokenStore
import com.spoticontroller.companion.auth.PkceHelper
import com.spoticontroller.companion.auth.SpotifyAuthManager
import com.spoticontroller.companion.service.BridgeStatus
import com.spoticontroller.companion.service.SpotiBridgeService
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var tokenStore: EncryptedPrefsTokenStore
    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    private lateinit var clientIdInput: EditText
    private lateinit var authStatusView: TextView
    private lateinit var connectSpotifyButton: Button
    private lateinit var disconnectSpotifyButton: Button
    private lateinit var bridgeStatusView: TextView
    private lateinit var startBridgeButton: Button
    private lateinit var stopBridgeButton: Button
    private lateinit var batteryStatusView: TextView
    private lateinit var batterySettingsButton: Button

    private var authStatusOverride: String? = null

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) {
            ensureWearEnginePermissionAndStartBridge()
        }

    private val bridgeStatusListener: (BridgeStatus) -> Unit = { status ->
        runOnUiThread {
            renderBridgeStatus(status)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tokenStore = EncryptedPrefsTokenStore(this)
        buildUi()
        refreshAllStatuses()
        handleAuthCallbackIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        SpotiBridgeService.addStatusListener(bridgeStatusListener)
    }

    override fun onResume() {
        super.onResume()
        refreshAllStatuses()
    }

    override fun onStop() {
        SpotiBridgeService.removeStatusListener(bridgeStatusListener)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthCallbackIntent(intent)
    }

    override fun onDestroy() {
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun buildUi() {
        val pad = dp(16)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        root.addView(TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 22f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 0, 0, dp(12))
        })

        // Spotify setup section
        root.addView(sectionHeader("Spotify OAuth (PKCE)"))

        root.addView(TextView(this).apply {
            text = "Spotify Client ID"
            textSize = 14f
        })

        clientIdInput = EditText(this).apply {
            hint = "Paste Spotify Developer Client ID"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            setSingleLine(true)
            setText(SpotiBridgeService.getConfiguredClientId(this@MainActivity))
        }
        root.addView(clientIdInput)

        val saveClientIdButton = Button(this).apply {
            text = "Save Client ID"
            setOnClickListener {
                val entered = clientIdInput.text.toString().trim()
                SpotiBridgeService.saveConfiguredClientId(this@MainActivity, entered)
                authStatusOverride = if (entered.isBlank()) {
                    "Client ID cleared; enter a valid Spotify Client ID."
                } else {
                    "Client ID saved."
                }
                refreshAuthStatus()
            }
        }
        root.addView(saveClientIdButton)

        authStatusView = TextView(this).apply {
            textSize = 15f
            setPadding(0, dp(8), 0, dp(8))
        }
        root.addView(authStatusView)

        connectSpotifyButton = Button(this).apply {
            text = "Conectar Spotify"
            setOnClickListener { startSpotifyAuthFlow() }
        }
        root.addView(connectSpotifyButton)

        disconnectSpotifyButton = Button(this).apply {
            text = "Disconnect Spotify"
            setOnClickListener {
                createAuthManager().logout()
                authStatusOverride = "Disconnected from Spotify."
                refreshAuthStatus()
            }
        }
        root.addView(disconnectSpotifyButton)

        root.addView(dividerView())

        // Watch P2P Bridge section
        root.addView(sectionHeader("Watch GT 5 P2P Bridge"))

        bridgeStatusView = TextView(this).apply {
            textSize = 15f
            setPadding(0, dp(4), 0, dp(8))
        }
        root.addView(bridgeStatusView)

        startBridgeButton = Button(this).apply {
            text = "Start Bridge Service"
            setOnClickListener { requestNotificationsAndStartBridge() }
        }
        root.addView(startBridgeButton)

        stopBridgeButton = Button(this).apply {
            text = "Stop Bridge Service"
            setOnClickListener {
                stopService(Intent(this@MainActivity, SpotiBridgeService::class.java))
            }
        }
        root.addView(stopBridgeButton)

        root.addView(dividerView())

        // Battery Optimization section
        root.addView(sectionHeader("Background Battery Optimization"))

        batteryStatusView = TextView(this).apply {
            textSize = 15f
            setPadding(0, dp(4), 0, dp(8))
        }
        root.addView(batteryStatusView)

        batterySettingsButton = Button(this).apply {
            text = "Disable Battery Optimization"
            setOnClickListener { openBatteryOptimizationSettings() }
        }
        root.addView(batterySettingsButton)

        setContentView(ScrollView(this).apply { addView(root) })
    }

    private fun sectionHeader(title: String): TextView = TextView(this).apply {
        text = title
        textSize = 17f
        setTypeface(null, Typeface.BOLD)
        setPadding(0, dp(8), 0, dp(6))
    }

    private fun dividerView(): View = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            dp(1),
        ).apply {
            topMargin = dp(14)
            bottomMargin = dp(8)
        }
        setBackgroundColor(0x22000000)
    }

    private fun createAuthManager(): SpotifyAuthManager {
        val clientId = SpotiBridgeService.getConfiguredClientId(this)
        return SpotifyAuthManager(
            clientId = clientId,
            redirectUri = BuildConfig.SPOTIFY_REDIRECT_URI,
            tokenStore = tokenStore,
        )
    }

    private fun startSpotifyAuthFlow() {
        val enteredClientId = clientIdInput.text.toString().trim()
        if (enteredClientId.isBlank()) {
            authStatusOverride = "Enter your Spotify Client ID before connecting."
            refreshAuthStatus()
            return
        }
        SpotiBridgeService.saveConfiguredClientId(this, enteredClientId)

        val verifier = PkceHelper.generateCodeVerifier()
        val challenge = PkceHelper.generateCodeChallenge(verifier)
        val state = PkceHelper.generateState()
        tokenStore.savePendingVerifier(state, verifier)

        val authUrl = createAuthManager().buildAuthUrl(challenge = challenge, state = state)
        authStatusOverride = "Opening Spotify login in browser..."
        refreshAuthStatus()

        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authUrl)))
        } catch (_: ActivityNotFoundException) {
            tokenStore.consumePendingVerifier(state)
            authStatusOverride = "No browser app found to open Spotify login."
            refreshAuthStatus()
        }
    }

    private fun handleAuthCallbackIntent(incomingIntent: Intent?) {
        val uri = incomingIntent?.data ?: return
        val expectedRedirect = Uri.parse(BuildConfig.SPOTIFY_REDIRECT_URI)
        if (uri.scheme != expectedRedirect.scheme || uri.host != expectedRedirect.host) {
            return
        }

        // Prevent re-processing the same callback URI on activity recreation.
        incomingIntent.data = null

        val oauthError = uri.getQueryParameter("error")
        if (!oauthError.isNullOrBlank()) {
            authStatusOverride = "Spotify authorization cancelled/failed: $oauthError"
            refreshAuthStatus()
            return
        }

        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        if (code.isNullOrBlank() || state.isNullOrBlank()) {
            authStatusOverride = "Spotify callback missing code or state."
            refreshAuthStatus()
            return
        }

        val verifier = tokenStore.consumePendingVerifier(state)
        if (verifier.isNullOrBlank()) {
            authStatusOverride = "Invalid or expired OAuth state; please try connecting again."
            refreshAuthStatus()
            return
        }

        val authManager = createAuthManager()
        authStatusOverride = "Exchanging Spotify authorization code..."
        connectSpotifyButton.isEnabled = false
        refreshAuthStatus()

        ioExecutor.execute {
            val result = authManager.exchangeCode(code, verifier)
            runOnUiThread {
                connectSpotifyButton.isEnabled = true
                result.fold(
                    onSuccess = {
                        authStatusOverride = "Spotify connected and tokens stored securely."
                        refreshAuthStatus()
                        if (SpotiBridgeService.currentStatus.isRunning) {
                            startBridgeServiceNow()
                        }
                    },
                    onFailure = { err ->
                        authStatusOverride = "Token exchange failed: ${err.message ?: "unknown error"}"
                        refreshAuthStatus()
                    },
                )
            }
        }
    }

    private fun requestNotificationsAndStartBridge() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        ensureWearEnginePermissionAndStartBridge()
    }

    private fun ensureWearEnginePermissionAndStartBridge() {
        try {
            val authClient = HiWear.getAuthClient(this)
            authClient.checkPermission(Permission.DEVICE_MANAGER)
                .addOnSuccessListener { granted ->
                    if (granted == true) {
                        startBridgeServiceNow()
                    } else {
                        authClient.requestPermission(
                            object : AuthCallback {
                                override fun onOk(permissions: Array<Permission>?) {
                                    val ok = permissions?.any { it.name == Permission.DEVICE_MANAGER.name } == true
                                    runOnUiThread {
                                        if (ok) {
                                            startBridgeServiceNow()
                                        } else {
                                            bridgeStatusView.text =
                                                "Service: Stopped\nDetail: Grant Wear Engine permission in app"
                                        }
                                    }
                                }

                                override fun onCancel() {
                                    runOnUiThread {
                                        bridgeStatusView.text =
                                            "Service: Stopped\nDetail: Grant Wear Engine permission in app"
                                    }
                                }
                            },
                            Permission.DEVICE_MANAGER,
                        ).addOnFailureListener {
                            // If Huawei Health / Wear Engine prompt cannot open, start service to surface exact error.
                            runOnUiThread { startBridgeServiceNow() }
                        }
                    }
                }
                .addOnFailureListener {
                    startBridgeServiceNow()
                }
        } catch (_: Throwable) {
            startBridgeServiceNow()
        }
    }

    private fun startBridgeServiceNow() {
        val enteredClientId = clientIdInput.text.toString().trim()
        if (enteredClientId.isNotBlank()) {
            SpotiBridgeService.saveConfiguredClientId(this, enteredClientId)
        }
        val intent = Intent(this, SpotiBridgeService::class.java)
            .setAction(SpotiBridgeService.ACTION_START)
        ContextCompat.startForegroundService(this, intent)
    }

    @SuppressLint("BatteryLife")
    private fun openBatteryOptimizationSettings() {
        val directIntent = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:$packageName"),
        )
        try {
            startActivity(directIntent)
        } catch (_: ActivityNotFoundException) {
            val fallbackIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            runCatching { startActivity(fallbackIntent) }
        }
    }

    private fun refreshAllStatuses() {
        refreshAuthStatus()
        renderBridgeStatus(SpotiBridgeService.currentStatus)
        refreshBatteryStatus()
    }

    private fun refreshAuthStatus() {
        val authManager = createAuthManager()
        val isAuthenticated = authManager.isAuthenticated()
        val clientIdConfigured = SpotiBridgeService.getConfiguredClientId(this).isNotBlank()

        val statusLine = when {
            authStatusOverride != null -> authStatusOverride!!
            isAuthenticated -> "Status: Connected to Spotify"
            !clientIdConfigured -> "Status: Enter Spotify Client ID and tap Conectar Spotify"
            else -> "Status: Not connected"
        }
        authStatusView.text = statusLine
        disconnectSpotifyButton.isEnabled = isAuthenticated
    }

    private fun renderBridgeStatus(status: BridgeStatus) {
        val stateLabel = if (status.isRunning) "Running" else "Stopped"
        bridgeStatusView.text = "Service: $stateLabel\nDetail: ${status.detail}"
        startBridgeButton.text = if (status.isRunning) "Restart Bridge Service" else "Start Bridge Service"
        stopBridgeButton.isEnabled = status.isRunning
    }

    private fun refreshBatteryStatus() {
        val powerManager = getSystemService(PowerManager::class.java)
        val ignoring = powerManager?.isIgnoringBatteryOptimizations(packageName) == true
        batteryStatusView.text = if (ignoring) {
            "Battery optimization: Disabled for SpotiController (recommended)"
        } else {
            "Battery optimization: Enabled (may stop Watch P2P bridge in background)"
        }
        batterySettingsButton.isEnabled = !ignoring
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
