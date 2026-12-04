import { Message, Builder, createP2pClient } from '../../common/wearengine.js';
import { PEER_CONFIG } from '../../common/peerConfig.js';
import { p2pBridge } from '../../common/p2pBridge.js';

export default {
    data: {
        status: 'Ready',
        lastReply: 'Waiting...',
        isPinging: false
    },

    onInit(deps) {
        const options = deps || {};
        if (typeof options.createP2pClient === 'function' || options.p2pClient) {
            this._initLegacyClient(options);
            return;
        }

        this._bridge = options.p2pBridge || p2pBridge;
        this._bridge.init({
            peerConfig: options.peerConfig,
            warn: options.warn
        });
        this._p2pClient = this._bridge.getClient();
    },

    _initLegacyClient(options) {
        const config = options.peerConfig || PEER_CONFIG;
        const warnFn = typeof options.warn === 'function' ? options.warn : function (msg) { console.warn(msg); };

        if (typeof options.createP2pClient === 'function') {
            this._p2pClient = options.createP2pClient();
        } else if (options.p2pClient) {
            this._p2pClient = options.p2pClient;
        } else {
            this._p2pClient = createP2pClient();
        }

        this._p2pClient.setPeerPkgName(config.packageName);
        this._p2pClient.setPeerFingerPrint(config.fingerPrint || '');
        if (!config.fingerPrint) {
            warnFn('SpotiController: companion SHA-256 fingerprint is blank in common/peerConfig.js');
        }

        const self = this;
        this._p2pClient.registerReceiver({
            onReceiveMessage: function (msg) {
                const payload = msg && typeof msg.data === 'string'
                    ? msg.data
                    : String((msg && msg.data) || '');
                self.lastReply = payload;
                self.status = payload === 'PONG' ? 'Connected' : 'Received';
                self.isPinging = false;
            },
            onFailure: function (err) {
                const code = err && err.code !== undefined ? err.code : 'unknown';
                self.status = 'Listener err: ' + code;
                self.isPinging = false;
            }
        });
    },

    onDestroy() {
        if (!this._bridge && this._p2pClient) {
            this._p2pClient.unregisterReceiver();
        }
    },

    onPingTap() {
        if (this._bridge) {
            const self = this;
            self.isPinging = true;
            self.status = 'Sending PING...';
            this._bridge.sendCommand('PING', {}).then(function (res) {
                self.isPinging = false;
                if (res && res.ok) {
                    self.lastReply = (res.data && res.data.pong) ? 'PONG' : JSON.stringify(res.data || {});
                    self.status = 'Connected';
                } else {
                    self.status = 'Error: ' + ((res && res.error) || 'PHONE_DISCONNECTED');
                }
            });
            return;
        }

        if (!this._p2pClient) {
            return;
        }
        const self = this;
        self.isPinging = true;
        self.status = 'Sending PING...';

        const builder = new Builder();
        builder.setDescription('PING');
        const message = new Message();
        message.builder = builder;

        this._p2pClient.send(message, {
            onSuccess: function () {
                if (self.lastReply !== 'PONG') {
                    self.status = 'PING sent';
                }
            },
            onFailure: function (err) {
                const code = err && err.code !== undefined ? err.code : 'unknown';
                self.isPinging = false;
                self.status = 'Send failed: ' + code;
            }
        });
    }
};
