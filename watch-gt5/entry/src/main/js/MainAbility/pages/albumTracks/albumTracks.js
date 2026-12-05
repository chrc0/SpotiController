import { p2pBridge } from '../../common/p2pBridge.js';
import {
    advancePageOffset,
    applyErrorBanner,
    clearErrorBanner,
    resolveNavigator,
    resolveTappedItem,
    rewindPageOffset
} from '../../common/pageHelpers.js';
import { formatClockHHMM, decorateMediaItems } from '../../common/uiStateHelpers.js';

const DEFAULT_CLOCK_INTERVAL_MS = 15000;

export default {
    data: {
        clockText: '00:00',
        title: 'Faixas',
        headerTitle: 'Faixas',
        albumId: '',
        albumUri: '',
        albumName: '',
        albumsOffset: 0,
        currentTrackUri: '',
        offset: 0,
        prevOffsets: [],
        items: [],
        hasMore: false,
        hasPrev: false,
        loading: false,
        inFlight: false,
        hasError: false,
        errorBanner: '',
        errorHint: '',
        isEmpty: false
    },

    onInit(deps) {
        const options = deps || {};
        this._destroyed = false;
        this._retryTimer = null;
        this._clockTimer = null;
        this._bridge = options.p2pBridge || p2pBridge;
        this._nav = resolveNavigator(options);
        this.offset = typeof this.offset === 'number' && this.offset >= 0 ? this.offset : 0;
        this.albumsOffset = typeof this.albumsOffset === 'number' && this.albumsOffset >= 0 ? this.albumsOffset : 0;
        this.currentTrackUri = this.currentTrackUri ? String(this.currentTrackUri) : '';
        this.headerTitle = this.albumName ? String(this.albumName) : this.title;
        this.clockText = formatClockHHMM(new Date());
        this.prevOffsets = [];
    },

    onShow() {
        this._destroyed = false;
        this._stopTimers();
        this.headerTitle = this.albumName ? String(this.albumName) : this.title;
        this.clockText = formatClockHHMM(new Date());
        this.loadTracks();

        const self = this;
        this._clockTimer = setInterval(function () {
            if (!self._destroyed) {
                self.clockText = formatClockHHMM(new Date());
            }
        }, DEFAULT_CLOCK_INTERVAL_MS);
    },

    onHide() {
        this._stopTimers();
    },

    onDestroy() {
        this._destroyed = true;
        this._stopTimers();
    },

    _syncCrownFocus() {
        if (typeof this.$element !== 'function' || this._destroyed) {
            return;
        }
        try {
            const el = this.$element('tracksList');
            if (el && typeof el.rotation === 'function') {
                el.rotation({ focus: true });
            }
        } catch (_err) {
            // Ignore Previewer/test DOM absence
        }
    },

    _stopTimers() {
        if (this._retryTimer !== null && this._retryTimer !== undefined) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
        if (this._clockTimer !== null && this._clockTimer !== undefined) {
            clearInterval(this._clockTimer);
            this._clockTimer = null;
        }
    },

    loadTracks(rollbackState, isBusyRetry) {
        const retrying = isBusyRetry === true;
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        if (!this.albumId) {
            applyErrorBanner(this, 'BAD_REQUEST');
            return;
        }
        if (this._retryTimer !== null && this._retryTimer !== undefined) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
        const self = this;
        self.loading = true;
        self.inFlight = true;
        clearErrorBanner(self);

        this._bridge.sendCommand('GET_ALBUM_TRACKS', {
            albumId: self.albumId,
            limit: 8,
            offset: self.offset
        }).then(function (res) {
            if (self._destroyed) {
                self.loading = false;
                self.inFlight = false;
                return;
            }
            if (res && res.ok) {
                self.loading = false;
                self.inFlight = false;
                const list = res.data && Array.isArray(res.data.items) ? res.data.items : [];
                self.items = decorateMediaItems(list, self.currentTrackUri);
                self.isEmpty = self.items.length === 0;
                self.hasMore = Boolean(res.data && res.data.hasMore);
                self.hasPrev = self.prevOffsets.length > 0 || self.offset > 0;
                self._syncCrownFocus();
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode === 'BUSY' && !retrying) {
                self._retryTimer = setTimeout(function () {
                    self._retryTimer = null;
                    self.inFlight = false;
                    if (!self._destroyed) {
                        self.loadTracks(rollbackState, true);
                    }
                }, 50);
                return;
            }
            self.loading = false;
            self.inFlight = false;
            if (
                rollbackState &&
                typeof rollbackState.offset === 'number' &&
                Array.isArray(rollbackState.prevOffsets)
            ) {
                self.offset = rollbackState.offset;
                self.prevOffsets = rollbackState.prevOffsets;
                self.hasPrev = self.prevOffsets.length > 0 || self.offset > 0;
            }
            applyErrorBanner(self, errCode);
        });
    },

    onNextPageTap() {
        if (this.inFlight || !this.hasMore) {
            return;
        }
        const rollbackState = {
            offset: this.offset,
            prevOffsets: this.prevOffsets.slice()
        };
        advancePageOffset(this);
        this.loadTracks(rollbackState);
    },

    onPrevPageTap() {
        if (this.inFlight || (!this.hasPrev && this.offset <= 0 && this.prevOffsets.length === 0)) {
            return;
        }
        const rollbackState = {
            offset: this.offset,
            prevOffsets: this.prevOffsets.slice()
        };
        rewindPageOffset(this);
        this.loadTracks(rollbackState);
    },

    onTrackTap(itemOrIndex) {
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        const track = resolveTappedItem(this.items, itemOrIndex);
        if (!track || !track.uri) {
            return;
        }
        const self = this;
        self.inFlight = true;
        clearErrorBanner(self);

        this._bridge.sendCommand('PLAY_ITEM', {
            uri: track.uri,
            contextUri: self.albumUri || null
        }).then(function (res) {
            self.inFlight = false;
            if (self._destroyed) {
                return;
            }
            if (res && res.ok) {
                self.currentTrackUri = track.uri;
                if (self._nav) {
                    self._nav.goIndex({
                        initialTab: 0,
                        currentTrackUri: track.uri
                    });
                }
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode !== 'BUSY') {
                applyErrorBanner(self, errCode);
            }
        });
    },

    onRetryTap() {
        this.loadTracks();
    },

    _returnToAlbumsTab() {
        if (this._nav) {
            this._nav.goIndex({
                initialTab: 2,
                albumsOffset: this.albumsOffset,
                currentTrackUri: this.currentTrackUri || ''
            });
        }
    },

    onBackTap() {
        this._returnToAlbumsTab();
    },

    onRootSwipe(event) {
        if (event && event.direction === 'right') {
            this._returnToAlbumsTab();
        }
    }
};
