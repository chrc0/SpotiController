import { p2pBridge } from '../../common/p2pBridge.js';
import {
    advancePageOffset,
    applyErrorBanner,
    clearErrorBanner,
    resolveNavigator,
    resolveTappedItem,
    rewindPageOffset
} from '../../common/pageHelpers.js';

export default {
    data: {
        title: 'Faixas',
        headerTitle: 'Faixas',
        albumId: '',
        albumUri: '',
        albumName: '',
        albumsOffset: 0,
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
        this._bridge = options.p2pBridge || p2pBridge;
        this._nav = resolveNavigator(options);
        this.offset = typeof this.offset === 'number' && this.offset >= 0 ? this.offset : 0;
        this.albumsOffset = typeof this.albumsOffset === 'number' && this.albumsOffset >= 0 ? this.albumsOffset : 0;
        this.headerTitle = this.albumName ? String(this.albumName) : this.title;
        this.prevOffsets = [];
    },

    onShow() {
        this._destroyed = false;
        this.headerTitle = this.albumName ? String(this.albumName) : this.title;
        this.loadTracks();
    },

    onDestroy() {
        this._destroyed = true;
        if (this._retryTimer !== null && this._retryTimer !== undefined) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
    },

    loadTracks(rollbackState, isBusyRetry) {
        const retrying = isBusyRetry === true;
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        if (this._retryTimer !== null && this._retryTimer !== undefined) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
        if (!this.albumId) {
            this.items = [];
            this.isEmpty = true;
            return;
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
                const data = res.data || {};
                const list = Array.isArray(data.items) ? data.items : [];
                self.items = list;
                self.hasMore = data.hasMore === true;
                self.hasPrev = self.prevOffsets.length > 0 || self.offset > 0;
                self.isEmpty = list.length === 0;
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
            if (rollbackState && typeof rollbackState.offset === 'number' && Array.isArray(rollbackState.prevOffsets)) {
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
                if (self._nav) {
                    self._nav.goIndex();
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

    onBackTap() {
        if (this._nav) {
            this._nav.goAlbums(this.albumsOffset);
        }
    }
};
