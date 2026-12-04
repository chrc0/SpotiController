package com.spoticontroller.companion.p2p

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeP2pTransport : P2pTransport {
    private var listener: ((deviceId: String, payload: String) -> Unit)? = null
    val sentMessages = mutableListOf<Pair<String, String>>()
    var sendResult: Result<Unit> = Result.success(Unit)
    var isListening = false
        private set

    override fun startListening(
        onMessage: (deviceId: String, payload: String) -> Unit,
        onError: (Throwable) -> Unit,
        onReady: () -> Unit
    ) {
        listener = onMessage
        isListening = true
        onReady()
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
        onResult(sendResult)
    }

    fun simulateIncoming(deviceId: String, payload: String) {
        listener?.invoke(deviceId, payload)
    }
}

class PingSpikeTest {

    @Test
    fun `receiving PING replies PONG to same device and invokes onPongSent`() {
        val transport = FakeP2pTransport()
        val responder = PingResponder(transport)
        val received = mutableListOf<String>()
        val delivered = mutableListOf<String>()
        val errors = mutableListOf<Throwable>()

        responder.start(
            onPingReceived = { received.add(it) },
            onPongSent = { delivered.add(it) },
            onError = { errors.add(it) }
        )
        assertTrue(transport.isListening)

        transport.simulateIncoming("watch-gt5-001", "PING")

        assertEquals(listOf("watch-gt5-001" to "PONG"), transport.sentMessages)
        assertEquals(listOf("watch-gt5-001"), received)
        assertEquals(listOf("watch-gt5-001"), delivered)
        assertTrue(errors.isEmpty())
    }

    @Test
    fun `PONG send failure propagates to onError and skips onPongSent`() {
        val transport = FakeP2pTransport().apply {
            sendResult = Result.failure(IllegalStateException("WearEngine send failed with code 206"))
        }
        val responder = PingResponder(transport)
        val delivered = mutableListOf<String>()
        val errors = mutableListOf<Throwable>()

        responder.start(
            onPongSent = { delivered.add(it) },
            onError = { errors.add(it) }
        )

        transport.simulateIncoming("watch-gt5-001", "PING")

        assertTrue(delivered.isEmpty())
        assertEquals(1, errors.size)
        assertTrue(errors.single().message?.contains("206") == true)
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

    @Test
    fun `FakeP2pTransport invokes onReady when listening begins`() {
        val transport = FakeP2pTransport()
        var readyCount = 0

        transport.startListening(
            onMessage = { _, _ -> },
            onReady = { readyCount++ }
        )

        assertTrue(transport.isListening)
        assertEquals(1, readyCount)
    }
}
