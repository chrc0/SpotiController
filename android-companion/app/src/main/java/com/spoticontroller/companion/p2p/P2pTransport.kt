package com.spoticontroller.companion.p2p

/**
 * Abstraction over watch-to-phone peer-to-peer messaging so transport logic
 * can be unit-tested on the JVM independently of Huawei Wear Engine.
 */
interface P2pTransport {
    fun startListening(
        onMessage: (deviceId: String, payload: String) -> Unit,
        onError: (Throwable) -> Unit = {},
        onReady: () -> Unit = {}
    )

    fun stopListening()

    fun sendMessage(
        deviceId: String,
        payload: String,
        onResult: (Result<Unit>) -> Unit = {}
    )
}

/**
 * Handles the baseline "PING" -> "PONG" connectivity spike over [P2pTransport].
 */
class PingResponder(
    private val transport: P2pTransport
) {
    fun start(
        onPingReceived: ((deviceId: String) -> Unit)? = null,
        onPongSent: ((deviceId: String) -> Unit)? = null,
        onError: (Throwable) -> Unit = {}
    ) {
        transport.startListening(
            onMessage = { deviceId, payload ->
                if (payload.trim() == PING_PAYLOAD) {
                    onPingReceived?.invoke(deviceId)
                    transport.sendMessage(deviceId, PONG_PAYLOAD) { result ->
                        result.fold(
                            onSuccess = { onPongSent?.invoke(deviceId) },
                            onFailure = { err -> onError(err) }
                        )
                    }
                }
            },
            onError = onError
        )
    }

    fun stop() {
        transport.stopListening()
    }

    companion object {
        const val PING_PAYLOAD = "PING"
        const val PONG_PAYLOAD = "PONG"
    }
}
