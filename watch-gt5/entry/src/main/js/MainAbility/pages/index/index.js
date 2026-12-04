import { Message, Builder, createP2pClient } from '../../common/wearengine.js';
import { PEER_CONFIG } from '../../common/peerConfig.js';
import { p2pBridge } from '../../common/p2pBridge.js';
import { applyErrorBanner, clearErrorBanner, resolveNavigator } from '../../common/pageHelpers.js';

const DEFAULT_POLL_INTERVAL_MS = 4000;

function clampVolume(value) {
    const num = typeof value === 'number' && !isNaN(value) ? Math.round(value) : 50;
    if (num < 0) {
        return 0;
    }
    if (num > 100) {
        return 100;
    }
    return num;
}

function normalizeRepeat(mode) {
    if (mode === 'context' || mode === 'track') {
        return mode;
    }
    return 'off';
}

function nextRepeatMode(current) {
    if (current === 'off') {
        return 'context';
    }
    if (current === 'context') {
        return 'track';
    }
    return 'off';
}

function formatRepeatLabel(mode) {
    if (mode === 'context') {
        return 'RPT All';
    }
    if (mode === 'track') {
        return 'RPT 1';
    }
    return 'RPT';
}

export default {
    data: {
        isPlaying: false,
        playLabel: '>',
        track: 'Nada tocando',
        artist: '',
        volume: 50,
        volumeText: '50%',
        shuffle: false,
        repeat: 'off',
        repeatLabel: 'RPT',
        uri: '',
        inFlight: false,
        hasError: false,
        errorBanner: '',
        errorHint: '',
        // Preserved for legacy pingSpike.test.mjs & p2pBridge.test.mjs compatibility
        status: 'Ready',
        lastReply: 'Waiting...',
        isPinging: false
    },

    onInit(deps) {
        const options = deps || {};
        this._pollTimer = null;
        this._active = false;
        this._destroyed = false;
        this._stateSeq = 0;
        this._pollIntervalMs = typeof options.pollIntervalMs === 'number' && options.pollIntervalMs > 0
            ? options.pollIntervalMs
            : DEFAULT_POLL_INTERVAL_MS;
        this._nav = resolveNavigator(options);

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

    onShow() {
        this._destroyed = false;
        this._active = true;
        this._stopPolling();
        this.refreshState(true);
        const self = this;
        this._pollTimer = setInterval(function () {
            if (self._active && !self._destroyed) {
                self.refreshState(true);
            }
        }, this._pollIntervalMs);
    },

    onHide() {
        this._active = false;
        this._stopPolling();
    },

    onDestroy() {
        this._active = false;
        this._destroyed = true;
        this._stopPolling();
        if (!this._bridge && this._p2pClient) {
            this._p2pClient.unregisterReceiver();
        }
    },

    _stopPolling() {
        if (this._pollTimer !== null && this._pollTimer !== undefined) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
    },

    _syncDerivedLabels() {
        this.playLabel = this.isPlaying ? '||' : '>';
        this.volumeText = String(this.volume) + '%';
        this.repeatLabel = formatRepeatLabel(this.repeat);
    },

    _applyPlaybackState(data) {
        const snapshot = data || {};
        this.isPlaying = snapshot.isPlaying === true;
        this.track = snapshot.track ? String(snapshot.track) : 'Nada tocando';
        this.artist = snapshot.artist ? String(snapshot.artist) : '';
        this.volume = clampVolume(snapshot.volume);
        this.shuffle = snapshot.shuffle === true;
        this.repeat = normalizeRepeat(snapshot.repeat);
        this.uri = snapshot.uri ? String(snapshot.uri) : '';
        this._syncDerivedLabels();
        clearErrorBanner(this);
    },

    refreshState(isPoll) {
        if (!this._bridge || this._destroyed) {
            return;
        }
        if (isPoll && this.inFlight) {
            return;
        }
        const self = this;
        const isBackground = isPoll === true;
        const requestSeq = this._stateSeq || 0;
        const sendOptions = isBackground ? { background: true } : undefined;
        this._bridge.sendCommand('GET_STATE', {}, sendOptions).then(function (res) {
            if (self._destroyed) {
                return;
            }
            if (isBackground && (self.inFlight || requestSeq !== (self._stateSeq || 0))) {
                return;
            }
            if (res && res.ok) {
                self._applyPlaybackState(res.data);
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (isBackground && errCode === 'BUSY') {
                return;
            }
            applyErrorBanner(self, errCode);
        });
    },

    _sendControlCommand(action, payload, onSuccess) {
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        const self = this;
        self.inFlight = true;
        self._stateSeq = (self._stateSeq || 0) + 1;
        this._bridge.sendCommand(action, payload || {}).then(function (res) {
            self.inFlight = false;
            if (self._destroyed) {
                return;
            }
            if (res && res.ok) {
                clearErrorBanner(self);
                if (typeof onSuccess === 'function') {
                    onSuccess(res.data || {});
                }
                self._syncDerivedLabels();
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode === 'BUSY') {
                return;
            }
            applyErrorBanner(self, errCode);
        });
    },

    onPlayPauseTap() {
        const self = this;
        const currentlyPlaying = this.isPlaying === true;
        this._sendControlCommand('CMD_PLAY_PAUSE', { currentlyPlaying: currentlyPlaying }, function () {
            self.isPlaying = !currentlyPlaying;
        });
    },

    onPrevTap() {
        const self = this;
        this._sendControlCommand('CMD_PREV', {}, function () {
            self.refreshState(false);
        });
    },

    onNextTap() {
        const self = this;
        this._sendControlCommand('CMD_NEXT', {}, function () {
            self.refreshState(false);
        });
    },

    onVolumeDownTap() {
        const self = this;
        const nextVol = clampVolume(this.volume - 10);
        this._sendControlCommand('CMD_VOLUME', { percent: nextVol }, function () {
            self.volume = nextVol;
        });
    },

    onVolumeUpTap() {
        const self = this;
        const nextVol = clampVolume(this.volume + 10);
        this._sendControlCommand('CMD_VOLUME', { percent: nextVol }, function () {
            self.volume = nextVol;
        });
    },

    onShuffleTap() {
        const self = this;
        const nextEnabled = !this.shuffle;
        this._sendControlCommand('CMD_SHUFFLE', { enabled: nextEnabled }, function () {
            self.shuffle = nextEnabled;
        });
    },

    onRepeatTap() {
        const self = this;
        const nextMode = nextRepeatMode(this.repeat);
        this._sendControlCommand('CMD_REPEAT', { mode: nextMode }, function () {
            self.repeat = nextMode;
        });
    },

    onRecentTap() {
        if (this._nav) {
            this._nav.goRecent();
        }
    },

    onAlbumsTap() {
        if (this._nav) {
            this._nav.goAlbums(0);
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
