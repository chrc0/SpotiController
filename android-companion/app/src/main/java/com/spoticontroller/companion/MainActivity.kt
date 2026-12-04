package com.spoticontroller.companion

import android.os.Bundle
import android.view.Gravity
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.spoticontroller.companion.p2p.HuaweiWearEngineTransport
import com.spoticontroller.companion.p2p.PingResponder

class MainActivity : AppCompatActivity() {

    private lateinit var statusView: TextView
    private var pingResponder: PingResponder? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        statusView = TextView(this).apply {
            text = "SpotiController Companion\nP2P Ping Spike Ready"
            textSize = 18f
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
        }
        setContentView(statusView)
    }

    override fun onStart() {
        super.onStart()
        val transport = HuaweiWearEngineTransport(this)
        val responder = PingResponder(transport)
        pingResponder = responder
        runCatching {
            responder.start(
                onPingReceived = { deviceId ->
                    runOnUiThread {
                        statusView.text = "PING received from $deviceId -> PONG sent"
                    }
                },
                onError = { err ->
                    runOnUiThread {
                        statusView.text = "Wear Engine waiting: ${err.message}"
                    }
                }
            )
        }.onFailure { err ->
            statusView.text = "Wear Engine unavailable: ${err.message}"
        }
    }

    override fun onStop() {
        runCatching { pingResponder?.stop() }
        pingResponder = null
        super.onStop()
    }
}
