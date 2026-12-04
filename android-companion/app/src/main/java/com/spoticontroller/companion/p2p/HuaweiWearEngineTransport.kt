package com.spoticontroller.companion.p2p

import android.content.Context
import com.huawei.wearengine.HiWear
import com.huawei.wearengine.common.WearEngineErrorCode
import com.huawei.wearengine.device.Device
import com.huawei.wearengine.device.DeviceClient
import com.huawei.wearengine.p2p.Message
import com.huawei.wearengine.p2p.P2pClient
import com.huawei.wearengine.p2p.Receiver
import com.huawei.wearengine.p2p.SendCallback
import java.nio.charset.StandardCharsets

/**
 * [P2pTransport] backed by Huawei Wear Engine (`com.huawei.hms:wearengine`).
 */
class HuaweiWearEngineTransport(
    context: Context,
    private val peerPkgName: String = DEFAULT_WATCH_PKG,
    private val peerFingerPrint: String = ""
) : P2pTransport {

    private val appContext: Context = context.applicationContext
    private val deviceClient: DeviceClient by lazy { HiWear.getDeviceClient(appContext) }
    private val p2pClient: P2pClient by lazy {
        HiWear.getP2pClient(appContext).apply {
            setPeerPkgName(peerPkgName)
            if (peerFingerPrint.isNotEmpty()) {
                setPeerFingerPrint(peerFingerPrint)
            }
        }
    }

    private var activeReceiver: Receiver? = null
    private var activeDevice: Device? = null

    override fun startListening(
        onMessage: (deviceId: String, payload: String) -> Unit,
        onError: (Throwable) -> Unit
    ) {
        stopListening()
        deviceClient.bondedDevices
            .addOnSuccessListener { devices ->
                val targetDevice = devices.firstOrNull { it.isConnected } ?: devices.firstOrNull()
                if (targetDevice == null) {
                    onError(IllegalStateException("No bonded Huawei wearable device found"))
                    return@addOnSuccessListener
                }
                activeDevice = targetDevice
                val receiver = Receiver { message ->
                    val data = message.data ?: ByteArray(0)
                    val payload = String(data, StandardCharsets.UTF_8)
                    val deviceId = targetDevice.uuid ?: targetDevice.name ?: DEFAULT_DEVICE_ID
                    onMessage(deviceId, payload)
                }
                activeReceiver = receiver
                p2pClient.registerReceiver(targetDevice, receiver)
                    .addOnFailureListener { err -> onError(err) }
            }
            .addOnFailureListener { err -> onError(err) }
    }

    override fun stopListening() {
        val receiver = activeReceiver ?: return
        activeReceiver = null
        p2pClient.unregisterReceiver(receiver)
    }

    override fun sendMessage(
        deviceId: String,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        val cached = activeDevice
        if (cached != null && (cached.uuid == deviceId || cached.name == deviceId)) {
            sendToDevice(cached, payload, onResult)
            return
        }
        deviceClient.bondedDevices
            .addOnSuccessListener { devices ->
                val target = devices.firstOrNull { it.uuid == deviceId || it.name == deviceId }
                    ?: devices.firstOrNull { it.isConnected }
                    ?: devices.firstOrNull()
                if (target == null) {
                    onResult(Result.failure(IllegalStateException("Target device $deviceId not bonded")))
                    return@addOnSuccessListener
                }
                activeDevice = target
                sendToDevice(target, payload, onResult)
            }
            .addOnFailureListener { err -> onResult(Result.failure(err)) }
    }

    private fun sendToDevice(
        device: Device,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        val message = Message.Builder()
            .setPayload(payload.toByteArray(StandardCharsets.UTF_8))
            .build()
        p2pClient.send(
            device,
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

    companion object {
        const val DEFAULT_WATCH_PKG = "com.spoticontroller.watch"
        const val DEFAULT_DEVICE_ID = "watch-gt5"
    }
}
