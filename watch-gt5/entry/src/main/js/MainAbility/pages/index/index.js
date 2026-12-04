import { P2pClient, Message, Builder } from '../../common/wearengine.js';

const COMPANION_PKG = 'com.spoticontroller.companion';
const COMPANION_FINGERPRINT = '';

export default {
    data: {
        status: 'Ready',
        lastReply: 'Waiting...',
        isPinging: false
    },

    onInit(deps = {}) {
        this._p2pClient = deps.p2pClient || new P2pClient();
        this._p2pClient.setPeerPkgName(COMPANION_PKG);
        if (COMPANION_FINGERPRINT) {
            this._p2pClient.setPeerFingerPrint(COMPANION_FINGERPRINT);
        }

        this._p2pClient.registerReceiver({
            onReceiveMessage: (msg) => {
                const payload = msg && typeof msg.data === 'string' ? msg.data : String((msg && msg.data) || '');
                this.lastReply = payload;
                this.status = payload === 'PONG' ? 'Connected' : 'Received';
                this.isPinging = false;
            },
            onFailure: (err) => {
                this.status = 'Listener err: ' + (err && err.code !== undefined ? err.code : 'unknown');
                this.isPinging = false;
            }
        });
    },

    onDestroy() {
        if (this._p2pClient) {
            this._p2pClient.unregisterReceiver();
        }
    },

    onPingTap() {
        if (!this._p2pClient) {
            return;
        }
        this.isPinging = true;
        this.status = 'Sending PING...';

        const builder = new Builder();
        builder.setDescription('PING');
        const message = new Message();
        message.builder = builder;

        this._p2pClient.send(message, {
            onSuccess: () => {
                if (this.lastReply !== 'PONG') {
                    this.status = 'PING sent';
                }
            },
            onFailure: (err) => {
                this.isPinging = false;
                this.status = 'Send failed: ' + (err && err.code !== undefined ? err.code : 'unknown');
            }
        });
    }
};
