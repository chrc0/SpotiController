import { Message, Builder, createP2pClient } from '../../common/wearengine.js';
import { PEER_CONFIG } from '../../common/peerConfig.js';
import { p2pBridge } from '../../common/p2pBridge.js';
import { mapErrorBanner } from '../../common/errorBanner.js';
import {
    applyErrorBanner,
    clearErrorBanner,
    resolveNavigator,
    resolveTappedItem
} from '../../common/pageHelpers.js';
import {
    formatClockHHMM,
    computeProgressPercent,
    stepPlaybackProgress,
    decorateMediaItems
} from '../../common/uiStateHelpers.js';

const DEFAULT_POLL_INTERVAL_MS = 4000;
const DEFAULT_CLOCK_INTERVAL_MS = 15000;
const DEFAULT_PROGRESS_TICK_MS = 1000;
const DEFAULT_CROWN_DEBOUNCE_MS = 250;
const RECENT_CACHE_TTL_MS = 15000;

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

function clampTabIndex(tab) {
    if (tab === 1 || tab === 2) {
        return tab;
    }
    return 0;
}

export default {
    data: {
        currentTab: 0,
        initialTab: 0,
        currentTrackUri: '',
        clockText: '00:00',

        isPlaying: false,
        track: 'Nada tocando',
        artist: '',
        uri: '',
        trackId: '',
        contextUri: '',
        progressMs: 0,
        durationMs: 0,
        progressPercent: 0,
        isSaved: false,
        deviceName: '',
        deviceLabel: 'Spotify Connect',
        canPrev: true,
        canNext: true,
        volume: 50,
        volumeText: '50%',
        showVolumeModal: false,

        inFlight: false,
        hasError: false,
        errorBanner: '',
        errorHint: '',

        recentItems: [],
        recentLoading: false,
        recentInFlight: false,
        recentEmpty: false,
        recentHasError: false,
        recentErrorBanner: '',

        albumItems: [],
        albumsOffset: 0,
        albumsPrevOffsets: [],
        albumsHasMore: false,
        albumsHasPrev: false,
        albumsLoading: false,
        albumsInFlight: false,
        albumsEmpty: false,
        albumsHasError: false,
        albumsErrorBanner: '',

        // Preserved for legacy pingSpike.test.mjs & p2pBridge.test.mjs compatibility
        status: 'Ready',
        lastReply: 'Waiting...',
        isPinging: false
    },

    onInit(deps) {
        const options = deps || {};
        this._pollTimer = null;
        this._clockTimer = null;
        this._progressTimer = null;
        this._crownTimer = null;
        this._recentRetryTimer = null;
        this._albumsRetryTimer = null;
        this._active = false;
        this._destroyed = false;
        this._stateSeq = 0;

        this._recentLoadedOnce = false;
        this._recentLoadedAt = 0;
        this._recentLoadedForUri = '';
        this._albumsLoadedOnce = false;

        this._pollIntervalMs = typeof options.pollIntervalMs === 'number' && options.pollIntervalMs > 0
            ? options.pollIntervalMs
            : DEFAULT_POLL_INTERVAL_MS;
        this._progressTickMs = typeof options.progressTickMs === 'number' && options.progressTickMs > 0
            ? options.progressTickMs
            : DEFAULT_PROGRESS_TICK_MS;
        this._progressStepMs = typeof options.progressStepMs === 'number' && options.progressStepMs > 0
            ? options.progressStepMs
            : this._progressTickMs;
        this._crownDebounceMs = typeof options.crownDebounceMs === 'number' && options.crownDebounceMs > 0
            ? options.crownDebounceMs
            : DEFAULT_CROWN_DEBOUNCE_MS;
        this._nowFn = typeof options.nowFn === 'function'
            ? options.nowFn
            : function () { return Date.now(); };

        this._nav = resolveNavigator(options);

        this.currentTab = clampTabIndex(this.initialTab);
        this.albumsOffset = typeof this.albumsOffset === 'number' && this.albumsOffset >= 0 ? this.albumsOffset : 0;
        if (!Array.isArray(this.albumsPrevOffsets)) {
            this.albumsPrevOffsets = [];
        }
        this.albumsHasPrev = this.albumsPrevOffsets.length > 0 || this.albumsOffset > 0;
        if (this.currentTrackUri && !this.uri) {
            this.uri = String(this.currentTrackUri);
        }
        this.clockText = formatClockHHMM(new Date());
        this.volumeText = String(clampVolume(this.volume)) + '%';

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
        this._stopAllTimers();
        this.clockText = formatClockHHMM(new Date());

        this.refreshState(true);
        if (this.currentTab === 1) {
            this.loadRecent(false);
        } else if (this.currentTab === 2) {
            this.loadAlbums(null, false);
        }
        this._syncCrownFocus();
        this._restartPollTimer();

        const self = this;
        this._clockTimer = setInterval(function () {
            if (self._active && !self._destroyed) {
                self.clockText = formatClockHHMM(new Date());
            }
        }, DEFAULT_CLOCK_INTERVAL_MS);

        this._progressTimer = setInterval(function () {
            if (!self._active || self._destroyed || !self.isPlaying || self.hasError || self.durationMs <= 0) {
                return;
            }
            self.progressMs = stepPlaybackProgress(self.progressMs, self.durationMs, self._progressStepMs);
            self.progressPercent = computeProgressPercent(self.progressMs, self.durationMs);
        }, this._progressTickMs);
    },

    onHide() {
        this._active = false;
        this._stopAllTimers();
    },

    onDestroy() {
        this._active = false;
        this._destroyed = true;
        this._stopAllTimers();
        if (!this._bridge && this._p2pClient) {
            this._p2pClient.unregisterReceiver();
        }
    },

    _stopAllTimers() {
        if (this._pollTimer !== null && this._pollTimer !== undefined) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
        if (this._clockTimer !== null && this._clockTimer !== undefined) {
            clearInterval(this._clockTimer);
            this._clockTimer = null;
        }
        if (this._progressTimer !== null && this._progressTimer !== undefined) {
            clearInterval(this._progressTimer);
            this._progressTimer = null;
        }
        if (this._crownTimer !== null && this._crownTimer !== undefined) {
            clearTimeout(this._crownTimer);
            this._crownTimer = null;
        }
        if (this._recentRetryTimer !== null && this._recentRetryTimer !== undefined) {
            clearTimeout(this._recentRetryTimer);
            this._recentRetryTimer = null;
        }
        if (this._albumsRetryTimer !== null && this._albumsRetryTimer !== undefined) {
            clearTimeout(this._albumsRetryTimer);
            this._albumsRetryTimer = null;
        }
    },

    _cancelCrownTimer() {
        if (this._crownTimer !== null && this._crownTimer !== undefined) {
            clearTimeout(this._crownTimer);
            this._crownTimer = null;
        }
    },

    _restartPollTimer() {
        if (this._pollTimer !== null && this._pollTimer !== undefined) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
        if (!this._active || this._destroyed) {
            return;
        }
        const self = this;
        this._pollTimer = setInterval(function () {
            if (self._active && !self._destroyed) {
                self.refreshState(true);
            }
        }, this._pollIntervalMs);
    },

    _syncCrownFocus() {
        if (typeof this.$element !== 'function' || this._destroyed) {
            return;
        }
        let targetId = 'crownSlider';
        if (this.currentTab === 1) {
            targetId = 'recentList';
        } else if (this.currentTab === 2) {
            targetId = 'albumsList';
        }
        try {
            const el = this.$element(targetId);
            if (el && typeof el.rotation === 'function') {
                el.rotation({ focus: true });
            }
        } catch (_err) {
            // Ignore Previewer/test DOM absence
        }
    },

    _switchToTab(targetIndex) {
        const nextIdx = clampTabIndex(targetIndex);
        this.currentTab = nextIdx;
        if (typeof this.$element === 'function') {
            try {
                const swiper = this.$element('mainSwiper');
                if (swiper && typeof swiper.swipeTo === 'function') {
                    swiper.swipeTo({ index: nextIdx });
                }
            } catch (_err) {
                // Ignore Previewer/test DOM absence
            }
        }
        this._syncCrownFocus();
    },

    _syncDerivedLabels() {
        this.volumeText = String(this.volume) + '%';
        this.deviceLabel = this.deviceName ? this.deviceName : 'Spotify Connect';
        this.progressPercent = this.hasError ? 0 : computeProgressPercent(this.progressMs, this.durationMs);
    },

    _redecorateLists() {
        if (Array.isArray(this.recentItems) && this.recentItems.length > 0) {
            this.recentItems = decorateMediaItems(this.recentItems, this.uri);
        }
        if (Array.isArray(this.albumItems) && this.albumItems.length > 0) {
            this.albumItems = decorateMediaItems(this.albumItems, this.contextUri);
        }
    },

    _applyNowPlayingError(errorCode, resetPollWindow) {
        applyErrorBanner(this, errorCode);
        this.progressPercent = 0;
        if (resetPollWindow === true) {
            this._restartPollTimer();
        }
    },

    _applyPlaybackState(data) {
        const snapshot = data || {};
        this.isPlaying = snapshot.isPlaying === true;
        this.track = snapshot.track ? String(snapshot.track) : 'Nada tocando';
        this.artist = snapshot.artist ? String(snapshot.artist) : '';
        if (this._crownTimer === null) {
            this.volume = clampVolume(snapshot.volume);
        }
        this.uri = snapshot.uri ? String(snapshot.uri) : '';
        this.currentTrackUri = this.uri;
        this.trackId = snapshot.trackId ? String(snapshot.trackId) : '';
        this.contextUri = snapshot.contextUri ? String(snapshot.contextUri) : '';
        this.progressMs = typeof snapshot.progressMs === 'number' && snapshot.progressMs > 0 ? snapshot.progressMs : 0;
        this.durationMs = typeof snapshot.durationMs === 'number' && snapshot.durationMs > 0 ? snapshot.durationMs : 0;
        this.isSaved = snapshot.isSaved === true && Boolean(this.trackId);
        this.deviceName = snapshot.deviceName ? String(snapshot.deviceName) : '';
        this.canPrev = snapshot.canPrev !== false;
        this.canNext = snapshot.canNext !== false;

        clearErrorBanner(this);
        this._syncDerivedLabels();
        this._redecorateLists();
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
            self._applyNowPlayingError(errCode);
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
            self._applyNowPlayingError(errCode, true);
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
        if (!this.canPrev || this.hasError) {
            return;
        }
        const self = this;
        this._sendControlCommand('CMD_PREV', {}, function () {
            self.refreshState(false);
        });
    },

    onNextTap() {
        if (!this.canNext || this.hasError) {
            return;
        }
        const self = this;
        this._sendControlCommand('CMD_NEXT', {}, function () {
            self.refreshState(false);
        });
    },

    onToggleSavedTap() {
        if (!this.trackId) {
            return;
        }
        const self = this;
        const nextSaved = !this.isSaved;
        this._sendControlCommand(
            'CMD_TOGGLE_SAVED',
            { trackId: this.trackId, save: nextSaved },
            function (resData) {
                if (resData && typeof resData.isSaved === 'boolean') {
                    self.isSaved = resData.isSaved;
                } else {
                    self.isSaved = nextSaved;
                }
            }
        );
    },

    onStatusPillTap() {
        this.refreshState(false);
    },

    onCrownVolumeChange(event) {
        const raw = event && typeof event.value === 'number'
            ? event.value
            : (event && typeof event.progress === 'number' ? event.progress : this.volume);
        const nextVol = clampVolume(raw);
        if (nextVol === this.volume && (this._crownTimer === null || this._crownTimer === undefined)) {
            return;
        }
        this.volume = nextVol;
        this.volumeText = String(nextVol) + '%';

        this._cancelCrownTimer();
        const self = this;
        this._crownTimer = setTimeout(function () {
            self._crownTimer = null;
            if (self._destroyed || !self._bridge) {
                return;
            }
            self._stateSeq = (self._stateSeq || 0) + 1;
            self._bridge.sendCommand('CMD_VOLUME', { percent: self.volume }).then(function (res) {
                if (self._destroyed) {
                    return;
                }
                if (res && res.ok) {
                    clearErrorBanner(self);
                    self._syncDerivedLabels();
                    return;
                }
                const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
                if (errCode !== 'BUSY') {
                    self._applyNowPlayingError(errCode, true);
                }
            });
        }, this._crownDebounceMs);
    },

    onOpenVolumeModal() {
        this.showVolumeModal = true;
        this._syncCrownFocus();
    },

    onCloseVolumeModal() {
        this.showVolumeModal = false;
        this._syncCrownFocus();
    },

    onVolumeDownTap() {
        this._cancelCrownTimer();
        const self = this;
        const nextVol = clampVolume(this.volume - 10);
        this._sendControlCommand('CMD_VOLUME', { percent: nextVol }, function () {
            self.volume = nextVol;
        });
    },

    onVolumeUpTap() {
        this._cancelCrownTimer();
        const self = this;
        const nextVol = clampVolume(this.volume + 10);
        this._sendControlCommand('CMD_VOLUME', { percent: nextVol }, function () {
            self.volume = nextVol;
        });
    },

    onTabChange(event) {
        const idx = event && typeof event.index === 'number' ? clampTabIndex(event.index) : 0;
        this.currentTab = idx;
        if (idx === 1) {
            const now = this._nowFn();
            const stale = !this._recentLoadedOnce ||
                (now - this._recentLoadedAt >= RECENT_CACHE_TTL_MS) ||
                (this._recentLoadedForUri !== this.uri);
            if (stale) {
                this.loadRecent(false);
            } else {
                this._syncCrownFocus();
            }
            return;
        }
        if (idx === 2) {
            if (!this._albumsLoadedOnce) {
                this.loadAlbums(null, false);
            } else {
                this._syncCrownFocus();
            }
            return;
        }
        this._syncCrownFocus();
    },

    loadRecent(isBusyRetry) {
        const retrying = isBusyRetry === true;
        if (this.recentInFlight || !this._bridge || this._destroyed) {
            return;
        }
        if (this._recentRetryTimer !== null && this._recentRetryTimer !== undefined) {
            clearTimeout(this._recentRetryTimer);
            this._recentRetryTimer = null;
        }
        const self = this;
        self.recentLoading = true;
        self.recentInFlight = true;
        self.recentHasError = false;
        self.recentErrorBanner = '';

        this._bridge.sendCommand('GET_RECENT', { limit: 8 }).then(function (res) {
            if (self._destroyed) {
                self.recentLoading = false;
                self.recentInFlight = false;
                return;
            }
            if (res && res.ok) {
                self.recentLoading = false;
                self.recentInFlight = false;
                const rawItems = res.data && Array.isArray(res.data.items) ? res.data.items : [];
                self.recentItems = decorateMediaItems(rawItems, self.uri);
                self.recentEmpty = self.recentItems.length === 0;
                self._recentLoadedOnce = true;
                self._recentLoadedAt = self._nowFn();
                self._recentLoadedForUri = self.uri;
                if (self.currentTab === 1) {
                    self._syncCrownFocus();
                }
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode === 'BUSY' && !retrying) {
                self._recentRetryTimer = setTimeout(function () {
                    self._recentRetryTimer = null;
                    self.recentInFlight = false;
                    if (!self._destroyed) {
                        self.loadRecent(true);
                    }
                }, 50);
                return;
            }
            self.recentLoading = false;
            self.recentInFlight = false;
            self.recentHasError = true;
            self.recentErrorBanner = mapErrorBanner(errCode).text;
        });
    },

    onRecentRetryTap() {
        this.loadRecent(false);
    },

    onRecentTrackTap(itemOrIndex) {
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        const track = resolveTappedItem(this.recentItems, itemOrIndex);
        if (!track || !track.uri) {
            return;
        }
        const self = this;
        self.inFlight = true;
        self._stateSeq = (self._stateSeq || 0) + 1;
        this.recentHasError = false;
        this.recentErrorBanner = '';

        this._bridge.sendCommand('PLAY_ITEM', { uri: track.uri }).then(function (res) {
            self.inFlight = false;
            if (self._destroyed) {
                return;
            }
            if (res && res.ok) {
                const prevUri = self.uri;
                self.uri = track.uri;
                self.currentTrackUri = track.uri;
                self.contextUri = '';
                if (prevUri !== track.uri) {
                    self.isSaved = false;
                    self.durationMs = 0;
                    self.trackId = track.id ? String(track.id) : '';
                } else if (track.id) {
                    self.trackId = String(track.id);
                }
                if (track.name) {
                    self.track = track.name;
                }
                if (track.artist) {
                    self.artist = track.artist;
                }
                self.isPlaying = true;
                self.progressMs = 0;
                self.progressPercent = 0;
                clearErrorBanner(self);
                self._redecorateLists();
                self._recentLoadedForUri = self.uri;
                self._switchToTab(0);
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode !== 'BUSY') {
                self.recentHasError = true;
                self.recentErrorBanner = mapErrorBanner(errCode).text;
            }
        });
    },

    loadAlbums(rollbackState, isBusyRetry) {
        const retrying = isBusyRetry === true;
        if (this.albumsInFlight || !this._bridge || this._destroyed) {
            return;
        }
        if (this._albumsRetryTimer !== null && this._albumsRetryTimer !== undefined) {
            clearTimeout(this._albumsRetryTimer);
            this._albumsRetryTimer = null;
        }
        const self = this;
        self.albumsLoading = true;
        self.albumsInFlight = true;
        self.albumsHasError = false;
        self.albumsErrorBanner = '';

        this._bridge.sendCommand('GET_ALBUMS', {
            limit: 8,
            offset: self.albumsOffset
        }).then(function (res) {
            if (self._destroyed) {
                self.albumsLoading = false;
                self.albumsInFlight = false;
                return;
            }
            if (res && res.ok) {
                self.albumsLoading = false;
                self.albumsInFlight = false;
                const rawItems = res.data && Array.isArray(res.data.items) ? res.data.items : [];
                self.albumItems = decorateMediaItems(rawItems, self.contextUri);
                self.albumsEmpty = self.albumItems.length === 0;
                self.albumsHasMore = Boolean(res.data && res.data.hasMore);
                self.albumsHasPrev = self.albumsPrevOffsets.length > 0 || self.albumsOffset > 0;
                self._albumsLoadedOnce = true;
                if (self.currentTab === 2) {
                    self._syncCrownFocus();
                }
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode === 'BUSY' && !retrying) {
                self._albumsRetryTimer = setTimeout(function () {
                    self._albumsRetryTimer = null;
                    self.albumsInFlight = false;
                    if (!self._destroyed) {
                        self.loadAlbums(rollbackState, true);
                    }
                }, 50);
                return;
            }
            self.albumsLoading = false;
            self.albumsInFlight = false;
            if (
                rollbackState &&
                typeof rollbackState.offset === 'number' &&
                Array.isArray(rollbackState.prevOffsets)
            ) {
                self.albumsOffset = rollbackState.offset;
                self.albumsPrevOffsets = rollbackState.prevOffsets;
                self.albumsHasPrev = self.albumsPrevOffsets.length > 0 || self.albumsOffset > 0;
            }
            self.albumsHasError = true;
            self.albumsErrorBanner = mapErrorBanner(errCode).text;
        });
    },

    onAlbumsRetryTap() {
        this.loadAlbums(null, false);
    },

    onAlbumsNextPageTap() {
        if (this.albumsInFlight || !this.albumsHasMore) {
            return;
        }
        const rollbackState = {
            offset: this.albumsOffset,
            prevOffsets: this.albumsPrevOffsets.slice()
        };
        const step = Array.isArray(this.albumItems) && this.albumItems.length > 0 ? this.albumItems.length : 8;
        this.albumsPrevOffsets.push(this.albumsOffset);
        this.albumsOffset = this.albumsOffset + step;
        this.loadAlbums(rollbackState, false);
    },

    onAlbumsPrevPageTap() {
        if (this.albumsInFlight || (!this.albumsHasPrev && this.albumsOffset <= 0 && this.albumsPrevOffsets.length === 0)) {
            return;
        }
        const rollbackState = {
            offset: this.albumsOffset,
            prevOffsets: this.albumsPrevOffsets.slice()
        };
        if (this.albumsPrevOffsets.length > 0) {
            this.albumsOffset = this.albumsPrevOffsets.pop();
        } else {
            this.albumsOffset = Math.max(0, this.albumsOffset - 8);
        }
        this.loadAlbums(rollbackState, false);
    },

    onAlbumTap(itemOrIndex) {
        if (this.albumsInFlight) {
            return;
        }
        const album = resolveTappedItem(this.albumItems, itemOrIndex);
        if (!album || !album.id) {
            return;
        }
        if (this._nav) {
            this._nav.goAlbumTracks(album, this.albumsOffset, this.uri || this.currentTrackUri);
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
