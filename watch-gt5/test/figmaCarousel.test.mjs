import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    formatClockHHMM,
    computeProgressPercent,
    stepPlaybackProgress,
    decorateMediaItems
} from '../entry/src/main/js/MainAbility/common/uiStateHelpers.js';
import { createNavigator, ROUTES } from '../entry/src/main/js/MainAbility/common/navigation.js';
import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainAbilityDir = path.resolve(__dirname, '../entry/src/main/js/MainAbility');

function mountIndex(deps = {}, params = {}) {
    const clonedData = {};
    for (const key of Object.keys(indexPage.data)) {
        const val = indexPage.data[key];
        clonedData[key] = Array.isArray(val) ? val.slice() : val;
    }
    const swipeCalls = [];
    const rotationCalls = [];
    const instance = {
        ...indexPage,
        data: { ...clonedData, ...params },
        _swipeCalls: swipeCalls,
        _rotationCalls: rotationCalls,
        $element(id) {
            if (id === 'mainSwiper') {
                return {
                    swipeTo(opts) {
                        swipeCalls.push(opts);
                    }
                };
            }
            if (id === 'crownSlider' || id === 'recentList' || id === 'albumsList') {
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
    instance.onInit(deps);
    if (deps && deps.t && typeof deps.t.after === 'function') {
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

test('uiStateHelpers: formats HH:mm clock, clamps progress percent/step, and decorates active media items', () => {
    const sampleDate = new Date(2026, 11, 5, 9, 4, 0);
    assert.equal(formatClockHHMM(sampleDate), '09:04');

    assert.equal(computeProgressPercent(45000, 180000), 25);
    assert.equal(computeProgressPercent(0, 0), 0);
    assert.equal(computeProgressPercent(5000, -10), 0);
    assert.equal(computeProgressPercent(250000, 180000), 100);

    assert.equal(stepPlaybackProgress(42000, 180000, 1000), 43000);
    assert.equal(stepPlaybackProgress(179500, 180000, 1000), 180000);
    assert.equal(stepPlaybackProgress(1000, 0, 1000), 0);

    const decorated = decorateMediaItems(
        [
            { id: 't1', name: 'Song 1', artist: 'Art 1', uri: 'spotify:track:t1' },
            { id: 't1', name: 'Song 1', artist: 'Art 1', uri: 'spotify:track:t2' }
        ],
        'spotify:track:t2'
    );
    assert.equal(decorated.length, 2);
    assert.equal(decorated[0].rowKey, '0_t1');
    assert.equal(decorated[0].isActive, false);
    assert.equal(decorated[1].rowKey, '1_t1');
    assert.equal(decorated[1].isActive, true);
});

test('navigation.js exposes 2-route INDEX and ALBUM_TRACKS navigation with carousel params', () => {
    assert.deepEqual(ROUTES, {
        INDEX: 'pages/index/index',
        ALBUM_TRACKS: 'pages/albumTracks/albumTracks'
    });
    const router = createFakeRouter();
    const nav = createNavigator(router);

    nav.goIndex({ initialTab: 2, albumsOffset: 8, currentTrackUri: 'spotify:track:trk-1' });
    assert.deepEqual(router.calls[0].options, {
        uri: 'pages/index/index',
        params: { initialTab: 2, albumsOffset: 8, currentTrackUri: 'spotify:track:trk-1' }
    });

    nav.goAlbumTracks(
        { id: 'alb-1', uri: 'spotify:album:alb-1', name: 'Dark Side' },
        8,
        'spotify:track:trk-1'
    );
    assert.deepEqual(router.calls[1].options, {
        uri: 'pages/albumTracks/albumTracks',
        params: {
            albumId: 'alb-1',
            albumUri: 'spotify:album:alb-1',
            albumName: 'Dark Side',
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:trk-1',
            offset: 0
        }
    });
});

test('NowPlaying: GET_STATE populates Figma metadata and highlights active items across Recentes and Albuns', async () => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Breathe',
                    artist: 'Pink Floyd',
                    volume: 65,
                    uri: 'spotify:track:trk-2',
                    trackId: 'trk-2',
                    contextUri: 'spotify:album:alb-2',
                    progressMs: 45000,
                    durationMs: 180000,
                    isSaved: true,
                    deviceName: 'Galaxy A56',
                    canPrev: false,
                    canNext: true
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex(
        { p2pBridge: bridge, router: createFakeRouter(), progressTickMs: 50000 },
        {
            recentItems: [
                { id: 'trk-1', name: 'Speak to Me', artist: 'Pink Floyd', uri: 'spotify:track:trk-1', rowKey: '0_trk-1', isActive: false },
                { id: 'trk-2', name: 'Breathe', artist: 'Pink Floyd', uri: 'spotify:track:trk-2', rowKey: '1_trk-2', isActive: false }
            ],
            albumItems: [
                { id: 'alb-1', name: 'Meddle', artist: 'Pink Floyd', uri: 'spotify:album:alb-1', rowKey: '0_alb-1', isActive: false },
                { id: 'alb-2', name: 'DSOTM', artist: 'Pink Floyd', uri: 'spotify:album:alb-2', rowKey: '1_alb-2', isActive: false }
            ]
        }
    );

    page.onShow();
    await flushPromises();

    assert.equal(page.isPlaying, true);
    assert.equal(page.track, 'Breathe');
    assert.equal(page.artist, 'Pink Floyd');
    assert.equal(page.trackId, 'trk-2');
    assert.equal(page.contextUri, 'spotify:album:alb-2');
    assert.equal(page.progressPercent, 25);
    assert.equal(page.isSaved, true);
    assert.equal(page.deviceName, 'Galaxy A56');
    assert.equal(page.canPrev, false);
    assert.equal(page.canNext, true);
    assert.equal(page.recentItems[0].isActive, false);
    assert.equal(page.recentItems[1].isActive, true);
    assert.equal(page.albumItems[0].isActive, false);
    assert.equal(page.albumItems[1].isActive, true);

    page.onDestroy();
});

test('NowPlaying: empty trackId or durationMs=0 clamps progressPercent to 0 and makes onToggleSavedTap a no-op', async () => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: false,
                    track: '',
                    artist: '',
                    volume: 40,
                    uri: null,
                    trackId: null,
                    progressMs: 0,
                    durationMs: 0,
                    isSaved: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({ p2pBridge: bridge, router: createFakeRouter() });
    page.onShow();
    await flushPromises();

    assert.equal(page.progressPercent, 0);
    assert.equal(page.trackId, '');
    const beforeCount = bridge.calls.length;
    page.onToggleSavedTap();
    await flushPromises();
    assert.equal(bridge.calls.length, beforeCount, 'must not send CMD_TOGGLE_SAVED when trackId is empty');

    page.onDestroy();
});

test('NowPlaying: local progress timer interpolates while playing, clamps at 100%, pauses on error/pause, and snaps on GET_STATE', async (t) => {
    let serverProgress = 9000;
    let shouldFailPoll = false;
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            if (shouldFailPoll) {
                return { ok: false, data: null, error: 'NO_ACTIVE_DEVICE' };
            }
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Short Intro',
                    artist: 'Artist',
                    volume: 50,
                    uri: 'spotify:track:s1',
                    trackId: 's1',
                    progressMs: serverProgress,
                    durationMs: 10000,
                    isSaved: false,
                    canPrev: true,
                    canNext: true
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({
        t,
        p2pBridge: bridge,
        router: createFakeRouter(),
        pollIntervalMs: 50000,
        progressTickMs: 30,
        progressStepMs: 600
    });
    page.onShow();
    await flushPromises();
    assert.equal(page.progressMs, 9000);
    assert.equal(page.progressPercent, 90);

    await new Promise((r) => setTimeout(r, 95));
    assert.equal(page.progressMs, 10000, 'must clamp at durationMs');
    assert.equal(page.progressPercent, 100, 'must never exceed 100%');

    // Error state clears progressPercent to 0 and halts advancement
    shouldFailPoll = true;
    page.refreshState(false);
    await flushPromises();
    assert.equal(page.hasError, true);
    assert.equal(page.progressPercent, 0);

    // Next authoritative GET_STATE snaps back to server progressMs
    shouldFailPoll = false;
    serverProgress = 2000;
    page.refreshState(false);
    await flushPromises();
    assert.equal(page.hasError, false);
    assert.equal(page.progressMs, 2000);
    assert.equal(page.progressPercent, 20);

    page.onDestroy();
});

test('NowPlaying: onToggleSavedTap toggles saved state and maps 403 NOT_AUTHENTICATED cleanly without flipping icon', async () => {
    let failWithUnauth = false;
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Time',
                    artist: 'Pink Floyd',
                    volume: 50,
                    uri: 'spotify:track:t-time',
                    trackId: 't-time',
                    progressMs: 1000,
                    durationMs: 100000,
                    isSaved: false,
                    canPrev: true,
                    canNext: true
                },
                error: null
            };
        }
        if (action === 'CMD_TOGGLE_SAVED') {
            if (failWithUnauth) {
                return { ok: false, data: null, error: 'NOT_AUTHENTICATED' };
            }
            return { ok: true, data: { isSaved: payload.save }, error: null };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({ p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 50000 });
    page.onShow();
    await flushPromises();
    assert.equal(page.isSaved, false);

    failWithUnauth = true;
    page.onToggleSavedTap();
    await flushPromises();
    assert.equal(page.isSaved, false, 'must keep isSaved unchanged on 403 NOT_AUTHENTICATED');
    assert.equal(page.hasError, true);
    assert.equal(page.errorBanner, 'Conecte o Spotify no celular');

    failWithUnauth = false;
    page.onToggleSavedTap();
    await flushPromises();
    const toggleCalls = bridge.calls.filter((c) => c.action === 'CMD_TOGGLE_SAVED');
    assert.equal(toggleCalls.length, 2);
    assert.deepEqual(toggleCalls[1].payload, { trackId: 't-time', save: true });
    assert.equal(page.isSaved, true);
    assert.equal(page.hasError, false);

    page.onDestroy();
});

test('NowPlaying: Prev/Next respect canPrev/canNext, crown volume coalesces rapid ticks, and modal adjusts volume', async () => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Us and Them',
                    artist: 'Pink Floyd',
                    volume: 50,
                    uri: 'spotify:track:u1',
                    trackId: 'u1',
                    progressMs: 10000,
                    durationMs: 100000,
                    isSaved: false,
                    deviceName: 'Galaxy A56',
                    canPrev: false,
                    canNext: false
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({
        p2pBridge: bridge,
        router: createFakeRouter(),
        pollIntervalMs: 50000,
        crownDebounceMs: 60
    });
    page.onShow();
    await flushPromises();

    page.onPrevTap();
    page.onNextTap();
    await flushPromises();
    assert.equal(bridge.calls.filter((c) => c.action === 'CMD_PREV').length, 0);
    assert.equal(bridge.calls.filter((c) => c.action === 'CMD_NEXT').length, 0);

    // Rapid physical crown ticks coalesce into a single CMD_VOLUME
    const crownTicks = [55, 60, 65, 70, 75, 80, 85, 90, 95, 70];
    for (const val of crownTicks) {
        page.onCrownVolumeChange({ value: val });
    }
    assert.equal(page.volume, 70, 'UI volume updates immediately on crown tick');
    assert.equal(bridge.calls.filter((c) => c.action === 'CMD_VOLUME').length, 0, 'debounced before window');

    await new Promise((r) => setTimeout(r, 90));
    const volCalls = bridge.calls.filter((c) => c.action === 'CMD_VOLUME');
    assert.equal(volCalls.length, 1, 'must coalesce 10 crown ticks into 1 CMD_VOLUME');
    assert.deepEqual(volCalls[0].payload, { percent: 70 });

    // Modal open / - / + / close
    page.onOpenVolumeModal();
    assert.equal(page.showVolumeModal, true);
    page.onVolumeUpTap();
    await flushPromises();
    assert.equal(page.volume, 80);
    page.onCloseVolumeModal();
    assert.equal(page.showVolumeModal, false);

    // Pending crown debounce cancelled on onDestroy
    page.onCrownVolumeChange({ value: 25 });
    page.onDestroy();
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(bridge.calls.filter((c) => c.action === 'CMD_VOLUME').length, 2);
});

test('Carousel tabs: lazy-loads Recentes with 15s/URI cache, jumps to NowPlaying on tap, and restores Albuns at offset', async (t) => {
    let fakeNow = 100000;
    let activeTrackUri = 'spotify:track:a';
    const router = createFakeRouter();
    const bridge = createFakeBridge((action, payload) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: activeTrackUri === 'spotify:track:b' ? 'Song B' : 'Song A',
                    artist: activeTrackUri === 'spotify:track:b' ? 'Artist B' : 'Artist A',
                    volume: 50,
                    uri: activeTrackUri,
                    trackId: activeTrackUri === 'spotify:track:b' ? 'b' : 'a',
                    contextUri: 'spotify:album:alb-9',
                    progressMs: 1000,
                    durationMs: 60000,
                    isSaved: false,
                    canPrev: true,
                    canNext: true
                },
                error: null
            };
        }
        if (action === 'GET_RECENT') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: 'a', name: 'Song A', artist: 'Artist A', uri: 'spotify:track:a' },
                        { id: 'b', name: 'Song B', artist: 'Artist B', uri: 'spotify:track:b' }
                    ]
                },
                error: null
            };
        }
        if (action === 'GET_ALBUMS') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: 'alb-9', name: 'Album Nine', artist: 'Artist A', uri: 'spotify:album:alb-9' }
                    ],
                    hasMore: false
                },
                error: null
            };
        }
        if (action === 'PLAY_ITEM') {
            activeTrackUri = payload.uri;
            return { ok: true, data: {}, error: null };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({
        t,
        p2pBridge: bridge,
        router,
        pollIntervalMs: 50000,
        nowFn: () => fakeNow
    });
    page.onShow();
    await flushPromises();

    // Swipe to tab 1 (Recentes): fetches GET_RECENT once
    page.onTabChange({ index: 1 });
    await flushPromises();
    assert.equal(page.currentTab, 1);
    assert.equal(bridge.calls.filter((c) => c.action === 'GET_RECENT').length, 1);
    assert.equal(page.recentItems[0].isActive, true);

    // Swipe away and back within 15s with same URI: skips re-fetch
    fakeNow += 5000;
    page.onTabChange({ index: 0 });
    page.onTabChange({ index: 1 });
    await flushPromises();
    assert.equal(bridge.calls.filter((c) => c.action === 'GET_RECENT').length, 1);

    // After >= 15s: re-fetches GET_RECENT
    fakeNow += 16000;
    page.onTabChange({ index: 0 });
    page.onTabChange({ index: 1 });
    await flushPromises();
    assert.equal(bridge.calls.filter((c) => c.action === 'GET_RECENT').length, 2);

    // Tapping track in Recentes plays item and switches back to NowPlaying (tab 0)
    page.onRecentTrackTap(1);
    await flushPromises();
    const playCall = bridge.calls.find((c) => c.action === 'PLAY_ITEM');
    assert.deepEqual(playCall.payload, { uri: 'spotify:track:b' });
    assert.equal(page.currentTab, 0);
    assert.equal(page.uri, 'spotify:track:b');
    page.onDestroy();

    // Returning from albumTracks with { initialTab: 2, albumsOffset: 8, currentTrackUri }
    const restored = mountIndex(
        { p2pBridge: bridge, router, pollIntervalMs: 50000 },
        { initialTab: 2, albumsOffset: 8, currentTrackUri: 'spotify:track:b' }
    );
    restored.onShow();
    await flushPromises();
    assert.equal(restored.currentTab, 2);
    const albumCalls = bridge.calls.filter((c) => c.action === 'GET_ALBUMS');
    assert.equal(albumCalls.length, 1);
    assert.deepEqual(albumCalls[0].payload, { limit: 8, offset: 8 });
    assert.equal(restored.albumsHasPrev, true);
    assert.equal(restored.albumItems[0].isActive, true);

    restored.onAlbumTap(0);
    assert.equal(router.calls.length, 1);
    assert.deepEqual(router.calls[0].options, {
        uri: 'pages/albumTracks/albumTracks',
        params: {
            albumId: 'alb-9',
            albumUri: 'spotify:album:alb-9',
            albumName: 'Album Nine',
            albumsOffset: 8,
            currentTrackUri: 'spotify:track:b',
            offset: 0
        }
    });
    restored.onDestroy();
});

test('index.hml and index.css implement 466x466 Figma 3-tab swiper without shuffle/repeat buttons', () => {
    const hml = fs.readFileSync(path.join(mainAbilityDir, 'pages/index/index.hml'), 'utf8');
    const css = fs.readFileSync(path.join(mainAbilityDir, 'pages/index/index.css'), 'utf8');

    assert.equal(hml.includes('<swiper'), true, 'index.hml must use <swiper>');
    assert.equal(hml.includes('onShuffleTap'), false, 'must not contain shuffle button');
    assert.equal(hml.includes('onRepeatTap'), false, 'must not contain repeat button');
    assert.equal(hml.includes('/common/icons/ic_play_circle.png'), true);
    assert.equal(hml.includes('/common/icons/ic_saved_on.png'), true);
    assert.equal(hml.includes('/common/icons/ic_device_vol.png'), true);
    assert.equal(hml.includes('tid="rowKey"'), true);

    assert.equal(css.toUpperCase().includes('#080A0B'), true, 'must use Figma background #080A0B');
    assert.equal(css.toUpperCase().includes('#171C19'), true, 'must use Figma pill surface #171C19');
    assert.equal(css.toUpperCase().includes('#222923'), true, 'must use Figma elevated surface #222923');
    assert.equal(css.toUpperCase().includes('#1DB954'), true, 'must use Figma primary #1DB954');
    assert.equal(css.includes('rgba('), false, 'must not use rgba()');
});

test('Digital Crown focus: routes rotation({ focus: true }) to crownSlider, recentList, and albumsList and keeps crownSlider active during volume modal', async (t) => {
    const hml = fs.readFileSync(path.join(mainAbilityDir, 'pages/index/index.hml'), 'utf8');
    assert.equal(hml.includes('id="crownSlider"'), true, 'slider must have id="crownSlider"');
    assert.equal(hml.includes('id="recentList"'), true, 'recent list must have id="recentList"');
    assert.equal(hml.includes('id="albumsList"'), true, 'albums list must have id="albumsList"');
    assert.equal(hml.includes('currentTab === 0 && !showVolumeModal'), false, 'crownSlider must remain mounted when volume modal is open');

    const bridge = createFakeBridge((action) => {
        if (action === 'GET_RECENT') {
            return { ok: true, data: { items: [{ id: 'r1', name: 'Song', artist: 'Art', uri: 'spotify:track:r1' }] }, error: null };
        }
        if (action === 'GET_ALBUMS') {
            return { ok: true, data: { items: [{ id: 'a1', name: 'Album', artist: 'Art', uri: 'spotify:album:a1' }], hasMore: false }, error: null };
        }
        return { ok: true, data: { isPlaying: true, track: 'T', artist: 'A', volume: 50 }, error: null };
    });

    const page = mountIndex({ t, p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 50000 });
    page.onShow();
    await flushPromises();
    assert.deepEqual(page._rotationCalls[page._rotationCalls.length - 1], {
        id: 'crownSlider',
        opts: { focus: true }
    });

    page.onTabChange({ index: 1 });
    await flushPromises();
    assert.deepEqual(page._rotationCalls[page._rotationCalls.length - 1], {
        id: 'recentList',
        opts: { focus: true }
    });

    page.onTabChange({ index: 2 });
    await flushPromises();
    assert.deepEqual(page._rotationCalls[page._rotationCalls.length - 1], {
        id: 'albumsList',
        opts: { focus: true }
    });

    page.onTabChange({ index: 0 });
    assert.deepEqual(page._rotationCalls[page._rotationCalls.length - 1], {
        id: 'crownSlider',
        opts: { focus: true }
    });
});

test('NowPlaying: onCrownVolumeChange ignores unchanged slider mount events and onVolumeUpTap/DownTap cancel pending crown debounce', async (t) => {
    const bridge = createFakeBridge(() => ({
        ok: true,
        data: { isPlaying: true, track: 'T', artist: 'A', volume: 50, canPrev: true, canNext: true },
        error: null
    }));

    const page = mountIndex({
        t,
        p2pBridge: bridge,
        router: createFakeRouter(),
        pollIntervalMs: 50000,
        crownDebounceMs: 50
    });
    page.onShow();
    await flushPromises();

    // Unchanged value on mount/poll must not schedule CMD_VOLUME
    page.onCrownVolumeChange({ value: 50 });
    await new Promise((r) => setTimeout(r, 75));
    assert.equal(bridge.calls.filter((c) => c.action === 'CMD_VOLUME').length, 0);

    // Pending crown debounce cancelled when user taps modal + button
    page.onCrownVolumeChange({ value: 35 });
    page.onVolumeUpTap();
    await new Promise((r) => setTimeout(r, 75));
    const volCalls = bridge.calls.filter((c) => c.action === 'CMD_VOLUME');
    assert.equal(volCalls.length, 1);
    assert.deepEqual(volCalls[0].payload, { percent: 45 });
    assert.equal(page.volume, 45);
});

test('Recentes: onRecentTrackTap clears stale durationMs, contextUri, and blank trackId before next GET_STATE', async (t) => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Old Album Song',
                    artist: 'Artist',
                    volume: 50,
                    uri: 'spotify:track:old',
                    trackId: 'old-id',
                    contextUri: 'spotify:album:old-alb',
                    progressMs: 120000,
                    durationMs: 240000,
                    isSaved: true
                },
                error: null
            };
        }
        if (action === 'GET_RECENT') {
            return {
                ok: true,
                data: {
                    items: [
                        { id: '', name: 'Standalone Track', artist: 'Solo', uri: 'spotify:track:new' }
                    ]
                },
                error: null
            };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex(
        { t, p2pBridge: bridge, router: createFakeRouter(), pollIntervalMs: 50000 },
        {
            albumItems: [
                { id: 'old-alb', name: 'Old Album', artist: 'Artist', uri: 'spotify:album:old-alb', rowKey: '0_old-alb', isActive: true }
            ]
        }
    );
    page.onShow();
    await flushPromises();
    assert.equal(page.durationMs, 240000);
    assert.equal(page.contextUri, 'spotify:album:old-alb');
    assert.equal(page.trackId, 'old-id');

    page.onTabChange({ index: 1 });
    await flushPromises();
    page.onRecentTrackTap(0);
    await flushPromises();

    assert.equal(page.durationMs, 0, 'must clear previous track durationMs');
    assert.equal(page.contextUri, '', 'must clear previous album contextUri');
    assert.equal(page.trackId, '', 'must clear previous trackId when tapped item id is blank');
    assert.equal(page.albumItems[0].isActive, false, 'must clear stale active album highlight');
});

test('NowPlaying: foreground command error restarts poll timer so 403 NOT_AUTHENTICATED banner stays visible for full poll interval', async (t) => {
    const bridge = createFakeBridge((action) => {
        if (action === 'GET_STATE') {
            return {
                ok: true,
                data: {
                    isPlaying: true,
                    track: 'Song',
                    artist: 'Artist',
                    volume: 50,
                    uri: 'spotify:track:s1',
                    trackId: 's1',
                    progressMs: 1000,
                    durationMs: 60000,
                    isSaved: false
                },
                error: null
            };
        }
        if (action === 'CMD_TOGGLE_SAVED') {
            return { ok: false, data: null, error: 'NOT_AUTHENTICATED' };
        }
        return { ok: true, data: {}, error: null };
    });

    const page = mountIndex({
        t,
        p2pBridge: bridge,
        router: createFakeRouter(),
        pollIntervalMs: 140
    });
    page.onShow();
    await flushPromises();
    assert.equal(page.hasError, false);

    // Wait 95ms into the 140ms poll window, then fail CMD_TOGGLE_SAVED
    await new Promise((r) => setTimeout(r, 95));
    page.onToggleSavedTap();
    await flushPromises();
    assert.equal(page.hasError, true);
    assert.equal(page.errorBanner, 'Conecte o Spotify no celular');

    // 70ms later (165ms from onShow > 140ms, but < 140ms since error): banner must STILL be visible
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(page.hasError, true, 'error banner must not be wiped prematurely by unaligned poll');

    // After full restarted 140ms window elapses, next poll clears banner cleanly
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(page.hasError, false);
});
