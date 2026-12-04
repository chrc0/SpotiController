import { p2pBridge } from '../../common/p2pBridge.js';
import {
    applyErrorBanner,
    clearErrorBanner,
    resolveNavigator,
    resolveTappedItem
} from '../../common/pageHelpers.js';

export default {
    data: {
        title: 'Recentes',
        items: [],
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
    },

    onShow() {
        this._destroyed = false;
        this.loadRecent();
    },

    onDestroy() {
        this._destroyed = true;
        if (this._retryTimer !== null && this._retryTimer !== undefined) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
    },

    loadRecent(isBusyRetry) {
        const retrying = isBusyRetry === true;
        if (this.inFlight || !this._bridge || this._destroyed) {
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

        this._bridge.sendCommand('GET_RECENT', { limit: 8 }).then(function (res) {
            if (self._destroyed) {
                self.loading = false;
                self.inFlight = false;
                return;
            }
            if (res && res.ok) {
                self.loading = false;
                self.inFlight = false;
                const data = res.data || {};
                const rawList = Array.isArray(data.items) ? data.items : [];
                const mappedList = [];
                for (let i = 0; i < rawList.length; i += 1) {
                    const item = rawList[i] || {};
                    mappedList.push({
                        id: item.id || '',
                        name: item.name || '',
                        artist: item.artist || '',
                        uri: item.uri || '',
                        rowKey: String(i) + '_' + (item.id || '')
                    });
                }
                self.items = mappedList;
                self.isEmpty = mappedList.length === 0;
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode === 'BUSY' && !retrying) {
                self._retryTimer = setTimeout(function () {
                    self._retryTimer = null;
                    self.inFlight = false;
                    if (!self._destroyed) {
                        self.loadRecent(true);
                    }
                }, 50);
                return;
            }
            self.loading = false;
            self.inFlight = false;
            applyErrorBanner(self, errCode);
        });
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

        this._bridge.sendCommand('PLAY_ITEM', { uri: track.uri }).then(function (res) {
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
        this.loadRecent();
    },

    onBackTap() {
        if (this._nav) {
            this._nav.goIndex();
        }
    }
};
