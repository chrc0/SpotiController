import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';
import albumTracksPage from '../entry/src/main/js/MainAbility/pages/albumTracks/albumTracks.js';
import { createP2pClient } from '../entry/src/main/js/MainAbility/common/wearengine.js';
import { createP2pBridge } from '../entry/src/main/js/MainAbility/common/p2pBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainAbilityDir = path.resolve(__dirname, '../entry/src/main/js/MainAbility');

function mountPage(pageDef, deps = {}, params = {}) {
    const clonedData = {};
    for (const key of Object.keys(pageDef.data)) {
        const val = pageDef.data[key];
        clonedData[key] = Array.isArray(val) ? val.slice() : val;
    }
    const rotationCalls = [];
    const instance = {
        ...pageDef,
        data: { ...clonedData, ...params },
        _rotationCalls: rotationCalls,
        $element(id) {
            if (id === 'tracksList' || id === 'crownSlider' || id === 'recentList' || id === 'albumsList') {
                return {
                    rotation(opts) {
                        rotationCalls.push({ id, opts });
                    }
                };
            }
            return null;
        }
    };
    for (const key of Object.keys(instance.data)) {
        Object.defineProperty(instance, key, {
            get() {
                return instance.data[key];
            },
            set(value) {
                instance.data[key] = value;
            },
            enumerable: true,
            configurable: true
        });
    }
    if (typeof instance.onInit === 'function') {
        instance.onInit(deps);
    }
    if (deps && deps.t && typeof deps.t.after === 'function' && typeof instance.onDestroy === 'function') {
        deps.t.after(() => instance.onDestroy());
    }
    return instance;
}

function createFakeBridge(handler) {
    const calls = [];
    return {
        calls,
        init() {
            return true;
        },
        getClient() {
            return null;
        },
        sendCommand(action, payload, options) {
            calls.push({ action, payload: payload || {}, options });
            return Promise.resolve(handler(action, payload || {}, calls.length, options));
        }
    };
}

function createFakeRouter() {
    const calls = [];
    return {
        calls,
        replace(options) {
            calls.push({ op: 'replace', options });
        }
    };
}

function flushPromises() {
    return Promise.resolve().then(() => Promise.resolve());
}

test('all Watch GT 5 JS, HML, and CSS files obey Lite Wearable / JerryScript constraints and legacy standalone pages are removed', () => {
    assert.equal(fs.existsSync(path.join(mainAbilityDir, 'pages/recent')), false, 'pages/recent must be removed');
    assert.equal(fs.existsSync(path.join(mainAbilityDir, 'pages/albums')), false, 'pages/albums must be removed');

    const jsFiles = [
        'common/navigation.js',
        'common/errorBanner.js',
        'common/pageHelpers.js',
        'common/uiStateHelpers.js',
        'common/p2pBridge.js',
        'common/wearengine.js',
        'app.js',
        'pages/index/index.js',
        'pages/albumTracks/albumTracks.js'
    ];
    for (const rel of jsFiles) {
        const fullPath = path.join(mainAbilityDir, rel);
        assert.equal(fs.existsSync(fullPath), true, `${rel} must exist`);
        const src = fs.readFileSync(fullPath, 'utf8');
        assert.equal(src.includes('globalThis'), false, `${rel} must not use globalThis`);
        assert.equal(src.includes('FeatureAbility'), false, `${rel} must not use FeatureAbility`);
        assert.equal(src.includes('?.'), false, `${rel} must not use ?.`);
        assert.equal(src.includes('??'), false, `${rel} must not use ??`);
        assert.equal(/\basync\b/.test(src), false, `${rel} must not use async`);
        assert.equal(/\bawait\b/.test(src), false, `${rel} must not use await`);
    }

    const cssFiles = [
        'pages/index/index.css',
        'pages/albumTracks/albumTracks.css'
    ];
    for (const rel of cssFiles) {
        const fullPath = path.join(mainAbilityDir, rel);
        const css = fs.readFileSync(fullPath, 'utf8');
        assert.equal(css.includes('rgba('), false, `${rel} must not use rgba()`);
        assert.equal(/\bgrid\b/.test(css), false, `${rel} must not use CSS grid`);
        assert.equal(/\bgap\s*:/.test(css), false, `${rel} must not use gap`);
        assert.equal(css.includes('box-shadow'), false, `${rel} must not use box-shadow`);
        assert.equal(/\d+(vh|vw|rem)\b/.test(css), false, `${rel} must not use vh/vw/rem`);
        assert.equal(css.includes('var(--'), false, `${rel} must not use CSS variables`);
    }

    const albumTracksHml = fs.readFileSync(path.join(mainAbilityDir, 'pages/albumTracks/albumTracks.hml'), 'utf8');
    const albumTracksCss = fs.readFileSync(path.join(mainAbilityDir, 'pages/albumTracks/albumTracks.css'), 'utf8');
    assert.equal(albumTracksHml.includes('tid="rowKey"'), true, 'albumTracks.hml must use tid="rowKey"');
    assert.equal(albumTracksHml.includes('id="tracksList"'), true, 'albumTracks.hml must have id="tracksList"');
    assert.equal(albumTracksHml.includes('/common/icons/ic_back.png'), true, 'albumTracks.hml must render ic_back.png');
    assert.equal(albumTracksHml.includes('onswipe="onRootSwipe"'), true, 'albumTracks.hml must bind onRootSwipe');
    assert.equal(albumTracksCss.toUpperCase().includes('#080A0B'), true, 'albumTracks.css must use #080A0B');
    assert.equal(albumTracksCss.toUpperCase().includes('#171C19'), true, 'albumTracks.css must use #171C19');
    assert.equal(albumTracksCss.toUpperCase().includes('#1DB954'), true, 'albumTracks.css must use #1DB954');
});

test('albumTracks: highlights active track, plays selected track in album context -> tab 0, and returns to tab 2 via button or right-swipe', async (t) => {
    const router = createFakeRouter();
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_ALBUM_TRACKS') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: 't1', name: 'Speak to Me', artist: 'Pink Floyd', uri: 'spotify:track:t1' },
                        { id: 't2', name: 'Breathe', artist: 'Pink Floyd', uri: 'spotify:track:t2' }
                    ],
                    hasMore: false
                },
                error: null
            };
        }
        if (action === 'PLAY_ITEM') {
            return { ok: true, data: {}, error: null };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountPage(
        albumTracksPage,
        { t, p2pBridge: bridge, router },
        {
            albumId: 'alb-ds',
            albumUri: 'spotify:album:alb-ds',
            albumName: 'Dark Side',
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:t2',
            offset: 0
        }
    );

    page.onShow();
    await flushPromises();

    assert.equal(page.headerTitle, 'Dark Side');
    assert.match(page.clockText, /^\d{2}:\d{2}$/);
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].rowKey, '0_t1');
    assert.equal(page.items[0].isActive, false);
    assert.equal(page.items[1].rowKey, '1_t2');
    assert.equal(page.items[1].isActive, true);
    assert.deepEqual(page._rotationCalls[page._rotationCalls.length - 1], {
        id: 'tracksList',
        opts: { focus: true }
    });

    // Non-right swipes do not exit
    page.onRootSwipe({ direction: 'left' });
    page.onRootSwipe({ direction: 'up' });
    assert.equal(router.calls.length, 0);

    // Right-swipe returns to index tab 2 preserving albumsOffset & currentTrackUri
    page.onRootSwipe({ direction: 'right' });
    assert.equal(router.calls.length, 1);
    assert.deepEqual(router.calls[0].options, {
        uri: 'pages/index/index',
        params: {
            initialTab: 2,
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:t2'
        }
    });

    // Back button also returns to index tab 2
    page.onBackTap();
    assert.equal(router.calls.length, 2);
    assert.deepEqual(router.calls[1].options, {
        uri: 'pages/index/index',
        params: {
            initialTab: 2,
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:t2'
        }
    });

    // Tapping track 0 plays in album context and navigates to NowPlaying (tab 0)
    page.onTrackTap(0);
    await flushPromises();
    const playCall = bridge.calls.find((c) => c.action === 'PLAY_ITEM');
    assert.deepEqual(playCall.payload, {
        uri: 'spotify:track:t1',
        contextUri: 'spotify:album:alb-ds'
    });
    assert.equal(router.calls.length, 3);
    assert.deepEqual(router.calls[2].options, {
        uri: 'pages/index/index',
        params: {
            initialTab: 0,
            currentTrackUri: 'spotify:track:t1'
        }
    });
});

test('albumTracks: supports variable-size pagination, rollback on failure, BUSY retry, and retry button', async (t) => {
    let failNextLoad = false;
    let busyOnce = false;
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_ALBUM_TRACKS') {
            if (busyOnce) {
                busyOnce = false;
                return { ok: false, data: null, error: 'BUSY' };
            }
            if (failNextLoad) {
                return { ok: false, data: null, error: 'NETWORK_ERROR' };
            }
            if (payload.offset === 0) {
                return {
                    ok: true,
                    data: {
                        items: [
                            { id: 't1', name: 'Track 1', artist: 'Art', uri: 'spotify:track:t1' },
                            { id: 't2', name: 'Track 2', artist: 'Art', uri: 'spotify:track:t2' },
                            { id: 't3', name: 'Track 3', artist: 'Art', uri: 'spotify:track:t3' }
                        ],
                        hasMore: true
                    },
                    error: null
                };
            }
            return {
                ok: true,
                data: {
                    items: [
                        { id: 't4', name: 'Track 4', artist: 'Art', uri: 'spotify:track:t4' }
                    ],
                    hasMore: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    busyOnce = true;
    const page = mountPage(
        albumTracksPage,
        { t, p2pBridge: bridge, router: createFakeRouter() },
        { albumId: 'alb-1', albumUri: 'spotify:album:alb-1', albumName: 'Album 1', albumsOffset: 0, offset: 0 }
    );
    page.onShow();
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(page.loading, false);
    assert.equal(page.items.length, 3);
    assert.equal(page.hasMore, true);
    assert.equal(page.hasPrev, false);

    // Advance to page 2 (offset 3), then fail on next attempt and verify rollback
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.offset, 3);
    assert.equal(page.hasPrev, true);

    page.hasMore = true;
    failNextLoad = true;
    page.onNextPageTap();
    await flushPromises();
    assert.equal(page.hasError, true);
    assert.equal(page.offset, 3, 'must roll back offset to 3 on failure');

    // Retry recovers page at offset 3 without corrupting prevOffsets
    failNextLoad = false;
    page.onRetryTap({ target: {} });
    await flushPromises();
    assert.equal(page.hasError, false);
    assert.equal(page.offset, 3);

    // Rewind back to offset 0
    page.onPrevPageTap();
    await flushPromises();
    assert.equal(page.offset, 0);
    assert.equal(page.hasPrev, false);
});

test('end-to-end flow: index (tab 2) -> albumTracks -> right-swipe back to index (tab 2) + foreground queue behind poll', async (t) => {
    const router = createFakeRouter();
    let registeredReceiver = null;
    const nativeEngine = {
        send(opts) {
            queueMicrotask(() => {
                if (opts.success) opts.success({ code: 207 });
            });
            const req = JSON.parse(opts.message);
            const delay = req.action === 'GET_STATE' ? 25 : 5;
            setTimeout(() => {
                if (!registeredReceiver) return;
                if (req.action === 'GET_STATE') {
                    registeredReceiver({
                        data: JSON.stringify({
                            id: req.id,
                            ok: true,
                            data: {
                                isPlaying: true,
                                track: 'Time',
                                artist: 'Pink Floyd',
                                volume: 60,
                                uri: 'spotify:track:time',
                                trackId: 'time',
                                contextUri: 'spotify:album:dsotm',
                                progressMs: 12000,
                                durationMs: 60000,
                                isSaved: true,
                                deviceName: 'Galaxy A56',
                                canPrev: true,
                                canNext: true
                            }
                        })
                    });
                } else if (req.action === 'GET_ALBUMS') {
                    registeredReceiver({
                        data: JSON.stringify({
                            id: req.id,
                            ok: true,
                            data: {
                                items: [
                                    { id: 'dsotm', name: 'DSOTM', artist: 'Pink Floyd', uri: 'spotify:album:dsotm' }
                                ],
                                hasMore: false
                            }
                        })
                    });
                } else if (req.action === 'GET_ALBUM_TRACKS') {
                    registeredReceiver({
                        data: JSON.stringify({
                            id: req.id,
                            ok: true,
                            data: {
                                items: [
                                    { id: 'time', name: 'Time', artist: 'Pink Floyd', uri: 'spotify:track:time' }
                                ],
                                hasMore: false
                            }
                        })
                    });
                }
            }, delay);
        },
        registerReceiver(opts) {
            registeredReceiver = opts.onReceiveMessage;
            if (opts.success) opts.success({ code: 0 });
        },
        unregisterReceiver(opts) {
            registeredReceiver = null;
            if (opts && opts.success) opts.success({ code: 0 });
        }
    };

    const realBridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });
    t.after(() => realBridge.destroy());

    // 1. Open index on tab 2 (Álbuns) at offset 8: foreground GET_ALBUMS queues cleanly behind background GET_STATE
    const indexVm = mountPage(
        indexPage,
        { t, p2pBridge: realBridge, router, pollIntervalMs: 50000 },
        { initialTab: 2, albumsOffset: 8, currentTrackUri: 'spotify:track:time' }
    );
    indexVm.onShow();
    await new Promise((r) => setTimeout(r, 70));

    assert.equal(indexVm.albumItems.length, 1);
    assert.equal(indexVm.albumItems[0].isActive, true);
    indexVm.onAlbumTap(0);
    indexVm.onDestroy();

    assert.equal(router.calls.length, 1);
    const toTracksParams = router.calls[0].options.params;
    assert.equal(router.calls[0].options.uri, 'pages/albumTracks/albumTracks');

    // 2. Mount albumTracks with those params, verify active track highlight, then swipe right back to index tab 2
    const tracksVm = mountPage(albumTracksPage, { t, p2pBridge: realBridge, router }, toTracksParams);
    tracksVm.onShow();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(tracksVm.items.length, 1);
    assert.equal(tracksVm.items[0].isActive, true);
    tracksVm.onRootSwipe({ direction: 'right' });
    tracksVm.onDestroy();

    assert.equal(router.calls.length, 2);
    assert.deepEqual(router.calls[1].options, {
        uri: 'pages/index/index',
        params: {
            initialTab: 2,
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:time'
        }
    });
});
