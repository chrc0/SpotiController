package com.spoticontroller.companion.p2p

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeP2pTransport : P2pTransport {
    private var listener: ((deviceId: String, payload: String) -> Unit)? = null
    val sentMessages = mutableListOf<Pair<String, String>>()
    var isListening = false
        private set

    override fun startListening(
        onMessage: (deviceId: String, payload: String) -> Unit,
        onError: (Throwable) -> Unit
    ) {
        listener = onMessage
        isListening = true
    }

    override fun stopListening() {
        listener = null
        isListening = false
    }

    override fun sendMessage(
        deviceId: String,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        sentMessages.add(deviceId to payload)
        onResult(Result.success(Unit))
    }

    fun simulateIncoming(deviceId: String, payload: String) {
        listener?.invoke(deviceId, payload)
    }
}

class PingSpikeTest {

    @Test
    fun `receiving PING replies PONG to same device`() {
        val transport = FakeP2pTransport()
        val responder = PingResponder(transport)

        responder.start()
        assertTrue(transport.isListening)

        transport.simulateIncoming("watch-gt5-001", "PING")

        assertEquals(listOf("watch-gt5-001" to "PONG"), transport.sentMessages)
    }

    @Test
    fun `receiving non-PING payload does not send PONG`() {
        val transport = FakeP2pTransport()
        val responder = PingResponder(transport)

        responder.start()
        transport.simulateIncoming("watch-gt5-001", "HELLO")

        assertTrue(transport.sentMessages.isEmpty())
    }

    @Test
    fun `stop stops listening on transport`() {
        val transport = FakeP2pTransport()
        val responder = PingResponder(transport)

        responder.start()
        responder.stop()

        assertTrue(!transport.isListening)
    }
}
