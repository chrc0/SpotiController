package com.spoticontroller.companion.p2p

import android.content.Context
import android.util.Log
import com.huawei.wearengine.HiWear
import com.huawei.wearengine.auth.AuthCallback
import com.huawei.wearengine.auth.AuthClient
import com.huawei.wearengine.auth.Permission
import com.huawei.wearengine.common.WearEngineErrorCode
import com.huawei.wearengine.device.Device
import com.huawei.wearengine.device.DeviceClient
import com.huawei.wearengine.monitor.MonitorClient
import com.huawei.wearengine.monitor.MonitorItem
import com.huawei.wearengine.monitor.MonitorListener
import com.huawei.wearengine.p2p.Message
import com.huawei.wearengine.p2p.P2pClient
import com.huawei.wearengine.p2p.Receiver
import com.huawei.wearengine.p2p.SendCallback
import com.spoticontroller.companion.BuildConfig
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicLong

/**
 * Lightweight descriptor of a bonded Huawei wearable device.
 */
data class WearDevice(
    val id: String,
    val name: String,
    val isConnected: Boolean,
    val nativeHandle: Any
)

/**
 * Thin SDK boundary over Huawei Wear Engine clients so [HuaweiWearEngineTransport]
 * lifecycle, permission checks, and device selection can be unit-tested on the JVM.
 */
interface WearEngineGateway {
    fun configurePeer(pkgName: String, fingerPrint: String)
    fun checkDeviceManagerPermission(onResult: (Result<Boolean>) -> Unit)
    fun requestDeviceManagerPermission(onDecision: (Result<Boolean>) -> Unit)
    fun fetchBondedDevices(onResult: (Result<List<WearDevice>>) -> Unit)
    fun registerReceiver(
        device: WearDevice,
        onReceive: (String) -> Unit,
        onError: (Throwable) -> Unit,
        onRegistered: () -> Unit = {}
    ): Any

    fun unregisterReceiver(token: Any)
    fun registerConnectionMonitor(device: WearDevice, onConnectionChanged: () -> Unit): Any? = null
    fun unregisterConnectionMonitor(token: Any) {}
    fun sendMessage(device: WearDevice, payload: String, onResult: (Result<Unit>) -> Unit)
}

/**
 * Production [WearEngineGateway] backed by `com.huawei.hms:wearengine`.
 */
class HuaweiWearEngineGateway(context: Context) : WearEngineGateway {
    private val appContext: Context = context.applicationContext
    private val authClient: AuthClient by lazy { HiWear.getAuthClient(appContext) }
    private val deviceClient: DeviceClient by lazy { HiWear.getDeviceClient(appContext) }
    private val p2pClient: P2pClient by lazy { HiWear.getP2pClient(appContext) }
    private val monitorClient: MonitorClient by lazy { HiWear.getMonitorClient(appContext) }

    override fun configurePeer(pkgName: String, fingerPrint: String) {
        p2pClient.setPeerPkgName(pkgName)
        if (fingerPrint.isNotBlank()) {
            p2pClient.setPeerFingerPrint(fingerPrint)
        }
    }

    override fun checkDeviceManagerPermission(onResult: (Result<Boolean>) -> Unit) {
        authClient.checkPermission(Permission.DEVICE_MANAGER)
            .addOnSuccessListener { granted -> onResult(Result.success(granted == true)) }
            .addOnFailureListener { err -> onResult(Result.failure(err)) }
    }

    override fun requestDeviceManagerPermission(onDecision: (Result<Boolean>) -> Unit) {
        authClient.requestPermission(
            object : AuthCallback {
                override fun onOk(permissions: Array<Permission>?) {
                    val granted = permissions?.any { it.name == Permission.DEVICE_MANAGER.name } == true
                    onDecision(Result.success(granted))
                }

                override fun onCancel() {
                    onDecision(Result.success(false))
                }
            },
            Permission.DEVICE_MANAGER
        ).addOnFailureListener { err ->
            onDecision(Result.failure(err))
        }
    }

    override fun fetchBondedDevices(onResult: (Result<List<WearDevice>>) -> Unit) {
        deviceClient.bondedDevices
            .addOnSuccessListener { devices ->
                val mapped = devices.map { device ->
                    val id = device.uuid ?: device.name ?: HuaweiWearEngineTransport.DEFAULT_DEVICE_ID
                    val name = device.name ?: id
                    WearDevice(
                        id = id,
                        name = name,
                        isConnected = device.isConnected,
                        nativeHandle = device
                    )
                }
                onResult(Result.success(mapped))
            }
            .addOnFailureListener { err -> onResult(Result.failure(err)) }
    }

    override fun registerReceiver(
        device: WearDevice,
        onReceive: (String) -> Unit,
        onError: (Throwable) -> Unit,
        onRegistered: () -> Unit
    ): Any {
        val nativeDevice = device.nativeHandle as Device
        val receiver = Receiver { message ->
            val data = message.data ?: ByteArray(0)
            onReceive(String(data, StandardCharsets.UTF_8))
        }
        p2pClient.registerReceiver(nativeDevice, receiver)
            .addOnSuccessListener { onRegistered() }
            .addOnFailureListener { err -> onError(err) }
        return receiver
    }

    override fun unregisterReceiver(token: Any) {
        val receiver = token as? Receiver ?: return
        p2pClient.unregisterReceiver(receiver)
    }

    override fun registerConnectionMonitor(device: WearDevice, onConnectionChanged: () -> Unit): Any? {
        val nativeDevice = device.nativeHandle as? Device ?: return null
        val listener = MonitorListener { _, item, _ ->
            if (item == null || item.name == MonitorItem.MONITOR_ITEM_CONNECTION.name) {
                onConnectionChanged()
            }
        }
        return runCatching {
            monitorClient.register(nativeDevice, MonitorItem.MONITOR_ITEM_CONNECTION, listener)
                .addOnFailureListener { err ->
                    Log.w(HuaweiWearEngineTransport.TAG, "MonitorClient.register failed", err)
                }
            listener
        }.getOrNull()
    }

    override fun unregisterConnectionMonitor(token: Any) {
        val listener = token as? MonitorListener ?: return
        runCatching { monitorClient.unregister(listener) }
    }

    override fun sendMessage(
        device: WearDevice,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        val nativeDevice = device.nativeHandle as Device
        val message = Message.Builder()
            .setPayload(payload.toByteArray(StandardCharsets.UTF_8))
            .build()
        p2pClient.send(
            nativeDevice,
            message,
            object : SendCallback {
                override fun onSendResult(resultCode: Int) {
                    if (resultCode == WearEngineErrorCode.ERROR_CODE_COMM_SUCCESS) {
                        onResult(Result.success(Unit))
                    } else {
                        onResult(
                            Result.failure(
                                IllegalStateException("WearEngine send failed with code $resultCode")
                            )
                        )
                    }
                }

                override fun onSendProgress(progress: Long) = Unit
            }
        ).addOnFailureListener { err ->
            onResult(Result.failure(err))
        }
    }
}

/**
 * [P2pTransport] backed by Huawei Wear Engine (`com.huawei.hms:wearengine`).
 */
class HuaweiWearEngineTransport(
    private val gateway: WearEngineGateway,
    private val peerConfig: PeerConfig = PeerConfig(),
    private val isDebugBuild: Boolean = BuildConfig.DEBUG,
    private val warnLogger: (String) -> Unit = { msg -> Log.w(TAG, msg) },
    private val allowPermissionPrompt: Boolean = false,
) : P2pTransport {

    constructor(
        context: Context,
        peerConfig: PeerConfig = PeerConfig(),
        allowPermissionPrompt: Boolean = false,
    ) : this(
        gateway = HuaweiWearEngineGateway(context),
        peerConfig = peerConfig,
        allowPermissionPrompt = allowPermissionPrompt,
    )

    private val sessionCounter = AtomicLong(0L)

    @Volatile
    private var activeSessionId: Long = 0L

    @Volatile
    private var activeReceiverToken: Any? = null

    @Volatile
    private var activeMonitorToken: Any? = null

    @Volatile
    private var activeDevice: WearDevice? = null

    @Synchronized
    private fun beginListeningSession(): Long {
        stopListening()
        val sessionId = sessionCounter.incrementAndGet()
        activeSessionId = sessionId
        return sessionId
    }

    override fun startListening(
        onMessage: (deviceId: String, payload: String) -> Unit,
        onError: (Throwable) -> Unit,
        onReady: () -> Unit
    ) {
        val sessionId = beginListeningSession()

        gateway.configurePeer(peerConfig.packageName, peerConfig.fingerPrint)
        if (isDebugBuild && !peerConfig.isFingerPrintConfigured) {
            warnLogger(
                "WATCH_APP_FINGERPRINT is blank; Wear Engine P2P requires the watch app SHA-256 fingerprint on hardware."
            )
        }

        ensureDeviceManagerPermission(sessionId, onError) {
            if (activeSessionId != sessionId) return@ensureDeviceManagerPermission
            gateway.fetchBondedDevices { result ->
                if (activeSessionId != sessionId) return@fetchBondedDevices
                result.fold(
                    onSuccess = { devices ->
                        val targetDevice = devices.firstOrNull { it.isConnected }
                        if (targetDevice == null) {
                            onError(IllegalStateException("No connected Huawei wearable device found"))
                            return@fold
                        }
                        if (activeSessionId != sessionId) return@fold
                        activeDevice = targetDevice
                        val token = gateway.registerReceiver(
                            device = targetDevice,
                            onReceive = { payload ->
                                if (activeSessionId == sessionId) {
                                    onMessage(targetDevice.id, payload)
                                }
                            },
                            onError = { err ->
                                if (activeSessionId == sessionId) {
                                    onError(err)
                                }
                            },
                            onRegistered = {
                                if (activeSessionId == sessionId) {
                                    onReady()
                                }
                            }
                        )
                        if (activeSessionId == sessionId) {
                            activeReceiverToken = token
                            val monitorToken = gateway.registerConnectionMonitor(targetDevice) {
                                if (activeSessionId != sessionId) return@registerConnectionMonitor
                                gateway.fetchBondedDevices { checkResult ->
                                    if (activeSessionId != sessionId) return@fetchBondedDevices
                                    val stillConnected = checkResult.getOrNull()?.any {
                                        it.isConnected && (it.id == targetDevice.id || it.name == targetDevice.name)
                                    } == true
                                    if (!stillConnected) {
                                        if (activeDevice === targetDevice) {
                                            activeDevice = null
                                        }
                                        onError(IllegalStateException("Watch connection lost"))
                                    }
                                }
                            }
                            if (activeSessionId == sessionId) {
                                activeMonitorToken = monitorToken
                            } else if (monitorToken != null) {
                                gateway.unregisterConnectionMonitor(monitorToken)
                            }
                        } else {
                            gateway.unregisterReceiver(token)
                        }
                    },
                    onFailure = { err ->
                        if (activeSessionId == sessionId) {
                            onError(err)
                        }
                    }
                )
            }
        }
    }

    private fun ensureDeviceManagerPermission(
        sessionId: Long,
        onError: (Throwable) -> Unit,
        onGranted: () -> Unit
    ) {
        gateway.checkDeviceManagerPermission { checkResult ->
            if (activeSessionId != sessionId) return@checkDeviceManagerPermission
            checkResult.fold(
                onSuccess = { alreadyGranted ->
                    if (alreadyGranted) {
                        onGranted()
                    } else if (!allowPermissionPrompt) {
                        onError(SecurityException(PERMISSION_REQUIRED_MESSAGE))
                    } else {
                        gateway.requestDeviceManagerPermission { decisionResult ->
                            if (activeSessionId != sessionId) return@requestDeviceManagerPermission
                            decisionResult.fold(
                                onSuccess = { granted ->
                                    if (granted) {
                                        onGranted()
                                    } else {
                                        onError(
                                            SecurityException(
                                                "Wear Engine Permission.DEVICE_MANAGER denied by user"
                                            )
                                        )
                                    }
                                },
                                onFailure = { err -> onError(err) }
                            )
                        }
                    }
                },
                onFailure = { err -> onError(err) }
            )
        }
    }

    @Synchronized
    override fun stopListening() {
        sessionCounter.incrementAndGet()
        activeSessionId = 0L
        activeDevice = null
        val monitorToken = activeMonitorToken
        activeMonitorToken = null
        if (monitorToken != null) {
            gateway.unregisterConnectionMonitor(monitorToken)
        }
        val token = activeReceiverToken ?: return
        activeReceiverToken = null
        gateway.unregisterReceiver(token)
    }

    override fun sendMessage(
        deviceId: String,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        val cached = activeDevice
        if (cached != null && cached.isConnected && (cached.id == deviceId || cached.name == deviceId)) {
            gateway.sendMessage(cached, payload) { sendResult ->
                if (sendResult.isFailure && activeDevice === cached) {
                    activeDevice = null
                }
                onResult(sendResult)
            }
            return
        }
        activeDevice = null
        gateway.fetchBondedDevices { result ->
            result.fold(
                onSuccess = { devices ->
                    val target = devices.firstOrNull {
                        it.isConnected && (it.id == deviceId || it.name == deviceId)
                    } ?: devices.firstOrNull { it.isConnected }
                    if (target == null) {
                        activeDevice = null
                        onResult(Result.failure(IllegalStateException("Target device $deviceId not connected")))
                        return@fold
                    }
                    activeDevice = target
                    gateway.sendMessage(target, payload) { sendResult ->
                        if (sendResult.isFailure && activeDevice === target) {
                            activeDevice = null
                        }
                        onResult(sendResult)
                    }
                },
                onFailure = { err ->
                    activeDevice = null
                    onResult(Result.failure(err))
                }
            )
        }
    }

    companion object {
        internal const val TAG = "HuaweiWearEngine"
        const val DEFAULT_DEVICE_ID = "watch-gt5"
        const val PERMISSION_REQUIRED_MESSAGE = "Grant Wear Engine permission in app"
    }
}
