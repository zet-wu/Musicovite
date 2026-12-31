import {CatalogLyricsProvider} from '@/features/lyrics/providers/builtin/CatalogLyricsProvider';
import type {CatalogSnapshot} from '@/features/lyrics/providers/builtin/CatalogCache';
import {describe, expect, it, vi} from 'vitest';
import {
    AmllLyricsProvider,
    KugouLyricsProvider,
    NeteaseLyricsProvider,
    QqMusicLyricsProvider
} from '@/features/lyrics/providers/builtin';

const query = {
    trackId: 'track',
    title: 'Song',
    artists: ['Artist'],
    album: 'Album',
    durationMs: 180_000
};

function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify(data), {status: 200, headers: {'Content-Type': 'application/json'}});
}

function toBase64(value: string): string {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    bytes.forEach(byte => binary += String.fromCharCode(byte));
    return btoa(binary);
}

function isQqSearchRequest(init?: RequestInit): boolean {
    return Boolean(init?.body && JSON.parse(String(init.body))['music.search.SearchCgiService']);
}

function qqSearchResponse() {
    return jsonResponse({code: 0, 'music.search.SearchCgiService': {code: 0, data: {body: {song: {list: [{
        mid: 'mid', id: 123, name: 'Song', singer: [{name: 'Artist'}], album: {name: 'Album'}, interval: 180
    }]}}}}});
}

describe('bundled lyrics providers', () => {
    it('AMLL 搜索 metadata 并延迟获取完整 TTML', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/api/search-lyrics')) {
                return jsonResponse([{id: 1, title: 'Song', artists: ['Artist'], platform: 'ncm', file: '1.ttml'}]);
            }
            return new Response('<tt></tt>', {status: 200});
        });
        const provider = new AmllLyricsProvider(request, 'https://amll.test');
        const signal = new AbortController().signal;

        const candidates = await provider.search(query, signal);
        expect(candidates[0].capabilities?.ttml).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
        await expect(provider.fetch(candidates[0], signal)).resolves.toEqual({kind: 'ttml', ttml: '<tt></tt>'});
    });

    it('网易优先返回 YRC 并携带翻译和音译', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('/search/')
            ? jsonResponse({result: {songs: [{id: 1, name: 'Song', ar: [{name: 'Artist'}], al: {name: 'Album'}, dt: 180000}]}})
            : jsonResponse({
                yrc: {lyric: '[0,100](0,100,0)Song'},
                tlyric: {lyric: '[00:00.000]旧翻译'},
                romalrc: {lyric: '[00:00.000]old'},
                ytlrc: {lyric: '[00:00.010]歌'},
                yromalrc: {lyric: '[00:00.010]song'}
            }));
        const provider = new NeteaseLyricsProvider(request);
        const signal = new AbortController().signal;
        const candidates = await provider.search(query, signal);

        await expect(provider.fetch(candidates[0], signal)).resolves.toMatchObject({
            kind: 'yrc',
            translation: '[00:00.010]歌',
            romanization: '[00:00.010]song'
        });
    });

    it('QQ 返回 QRC 及 companion tracks', async () => {
        const request = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => isQqSearchRequest(init)
            ? qqSearchResponse()
            : jsonResponse({code: 0, req_0: {code: 0, data: {
                qrc: 1,
                lyric: toBase64('<LyricInfo LyricContent="[0,100]S(0,100)"/>'),
                trans: toBase64('[00:00.000]歌'),
                roma: toBase64('<LyricInfo LyricContent="[0,100]Song(0,100)"/>')
            }}}));
        const provider = new QqMusicLyricsProvider(request);
        const signal = new AbortController().signal;
        const candidates = await provider.search(query, signal);

        expect(candidates[0]).toMatchObject({candidateId: 'mid', title: 'Song', artists: ['Artist'], album: 'Album', durationMs: 180_000});
        expect(candidates[0].providerData).toEqual({songmid: 'mid', songid: 123});
        expect(String(request.mock.calls[0][0])).toBe('https://u.y.qq.com/cgi-bin/musicu.fcg');
        expect(request.mock.calls[0][1]?.method).toBe('POST');
        expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
            'music.search.SearchCgiService': {
                module: 'music.search.SearchCgiService',
                method: 'DoSearchForQQMusicDesktop',
                param: {query: 'Song Artist', search_type: 0, page_num: 1, num_per_page: 30}
            }
        });

        await expect(provider.fetch(candidates[0], signal)).resolves.toMatchObject({
            kind: 'qrc',
            lyrics: '[0,100]S(0,100)',
            romanizationQrc: '[0,100]Song(0,100)'
        });
        expect(request).toHaveBeenCalledTimes(3);
        expect(new Headers(request.mock.calls[1][1]?.headers).get('referer')).toBe('https://y.qq.com/');
    });

    it('QQ musicu 搜索返回 2001 时使用备用接口', async () => {
        const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes('search_for_qq_cp')) return jsonResponse({code: 0, data: {song: {list: [{
                songmid: 'legacy-mid', songid: 456, songname: 'Song',
                singer: [{name: 'Artist'}], albumname: 'Album', interval: 180
            }]}}});
            if (isQqSearchRequest(init)) return jsonResponse({code: 0, 'music.search.SearchCgiService': {code: 2001}});
            return jsonResponse({code: 0, req_0: {code: 0, data: {
                qrc: 1, lyric: toBase64('<LyricInfo LyricContent="[0,100]S(0,100)"/>')
            }}});
        });
        const provider = new QqMusicLyricsProvider(request);

        const candidates = await provider.search(query, new AbortController().signal);

        expect(candidates[0]).toMatchObject({candidateId: 'legacy-mid', title: 'Song', album: 'Album', durationMs: 180_000});
        expect(candidates[0].providerData).toEqual({songmid: 'legacy-mid', songid: 456});
        await expect(provider.fetch(candidates[0], new AbortController().signal))
            .resolves.toMatchObject({kind: 'qrc', lyrics: '[0,100]S(0,100)'});
        expect(request).toHaveBeenCalledTimes(5);
        expect(String(request.mock.calls[1][0])).toContain('search_for_qq_cp');
    });

    it('QQ musicu 返回空列表时也尝试备用搜索', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('search_for_qq_cp')
            ? jsonResponse({code: 0, data: {song: {list: [{songmid: 'legacy-mid', songname: 'Song'}]}}})
            : jsonResponse({code: 0, 'music.search.SearchCgiService': {code: 0, data: {body: {song: {list: []}}}}}));
        const provider = new QqMusicLyricsProvider(request);

        await expect(provider.search(query, new AbortController().signal))
            .resolves.toMatchObject([{candidateId: 'legacy-mid'}]);
    });

    it('QQ 两个搜索接口都失败时保留原始错误码', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('search_for_qq_cp')
            ? jsonResponse({code: 3001})
            : jsonResponse({code: 0, 'music.search.SearchCgiService': {code: 2001}}));
        const provider = new QqMusicLyricsProvider(request);

        await expect(provider.search(query, new AbortController().signal)).rejects.toThrow('2001');
    });

    it('QQ 仅在 musicu 成功响应无歌词时回退网页 LRC 接口', async () => {
        const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (isQqSearchRequest(init)) return qqSearchResponse();
            if (String(input).includes('musicu.fcg')) return jsonResponse({code: 0, req_0: {code: 0, data: null}});
            return jsonResponse({lyric: '[00:00.000]Song'});
        });
        const provider = new QqMusicLyricsProvider(request);
        const candidates = await provider.search(query, new AbortController().signal);
        await expect(provider.fetch(candidates[0], new AbortController().signal))
            .resolves.toMatchObject({
                kind: 'lrc',
                lyrics: '[00:00.000]Song',
                fallbackFrom: 'qrc',
                fallbackReason: 'source-unavailable'
            });
    });

    it('QQ musicu 业务错误重试后仍优先返回 QRC', async () => {
        let musicuAttempts = 0;
        const request = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            if (isQqSearchRequest(init)) return qqSearchResponse();
            musicuAttempts++;
            return musicuAttempts === 1
                ? jsonResponse({code: 0, req_0: {code: 24001}})
                : jsonResponse({code: 0, req_0: {code: 0, data: {
                    qrc: 1,
                    lyric: toBase64('<LyricInfo LyricContent="[0,100]S(0,100)"/>')
                }}});
        });
        const provider = new QqMusicLyricsProvider(request);
        const signal = new AbortController().signal;
        const candidates = await provider.search(query, signal);

        await expect(provider.fetch(candidates[0], signal)).resolves.toMatchObject({kind: 'qrc'});
        expect(musicuAttempts).toBe(2);
        expect(request.mock.calls.some(call => String(call[0]).includes('fcg_query_lyric_new'))).toBe(false);
    });

    it('QQ musicu 持续受限时不伪装成 LRC 降级', async () => {
        const request = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => isQqSearchRequest(init)
            ? qqSearchResponse()
            : jsonResponse({code: 0, req_0: {code: 24001}}));
        const provider = new QqMusicLyricsProvider(request);
        const signal = new AbortController().signal;
        const candidates = await provider.search(query, signal);

        await expect(provider.fetch(candidates[0], signal)).rejects.toThrow('24001');
        expect(request).toHaveBeenCalledTimes(5);
        expect(request.mock.calls.some(call => String(call[0]).includes('fcg_query_lyric_new'))).toBe(false);
    });

    it('酷狗分离 metadata search 与 KRC fetch', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/api/v3/search/song')) {
                return jsonResponse({data: {info: [{
                    hash: 'hash', songname: 'Song', singername: 'Artist', duration: 180, album_audio_id: 123
                }]}});
            }
            if (url.includes('/search?')) return jsonResponse({candidates: [
                {id: 'wrong-duration', accesskey: 'wrong', duration: 200000},
                {id: 'lyric', accesskey: 'key', duration: 180000}
            ]});
            return jsonResponse({fmt: 'krc', content: toBase64('krc1payload')});
        });
        const provider = new KugouLyricsProvider(request);
        const signal = new AbortController().signal;
        const candidates = await provider.search(query, signal);

        const payload = await provider.fetch(candidates[0], signal);
        expect(payload.kind).toBe('krc');
        expect(String(request.mock.calls[3][0])).toContain('id=lyric');
        expect(request).toHaveBeenCalledTimes(4);
    });

    it('酷狗移动搜索失败时回退网页接口', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('mobiles.kugou.com')) return new Response('', {status: 503});
            return jsonResponse({data: {lists: [{
                FileHash: 'fallback', SongName: 'Song', SingerName: 'Artist', Duration: 180
            }]}});
        });
        const provider = new KugouLyricsProvider(request);

        const candidates = await provider.search(query, new AbortController().signal);

        expect(candidates[0].providerData).toMatchObject({hash: 'fallback'});
        expect(request).toHaveBeenCalledTimes(8);
    });

    it('网易云组合关键词先于纯标题，三十条入口合并候选并保留时长过滤', async () => {
        const keywords: string[] = [];
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            expect(url.pathname).toBe('/api/search/get/web');
            expect(url.searchParams.get('limit')).toBe('30');
            keywords.push(url.searchParams.get('s')!);
            return jsonResponse({result: {songs: [{id: 1, name: 'Song', ar: [{name: 'Artist'}], dt: 180000}, {id: 2, name: 'Song', dt: 210000}]}});
        });
        const rows = await new NeteaseLyricsProvider(request).search(query, new AbortController().signal);
        expect(keywords).toEqual(['Song Artist', 'Song']);
        expect(rows).toHaveLength(2);
        expect(rows.find(row => row.candidateId === '2')?.identityScore).toBe(0);
    });

    it('空白标题返回空候选，响应解析错误中止后续关键词', async () => {
        const request = vi.fn(async () => new Response('invalid JSON', {status: 200}));
        const provider = new NeteaseLyricsProvider(request);
        await expect(provider.search({...query, title: '  '}, new AbortController().signal)).resolves.toEqual([]);
        expect(request).not.toHaveBeenCalled();
        await expect(provider.search(query, new AbortController().signal)).rejects.toThrow(SyntaxError);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('酷狗拒绝失败状态并使用歌曲 hash 对主备结果去重', async () => {
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (url.hostname === 'mobiles.kugou.com') {
                return url.searchParams.get('keyword') === 'Song Artist'
                    ? jsonResponse({status: 1, data: {info: [{hash: 'same', album_audio_id: 123, songname: 'Song', duration: 180}]}})
                    : jsonResponse({status: 0, data: {info: [{hash: 'invalid'}]}});
            }
            return jsonResponse({status: 1, data: {lists: [{FileHash: 'same', SongName: 'Song', Duration: 180}]}});
        });
        const rows = await new KugouLyricsProvider(request).search(query, new AbortController().signal);
        expect(rows.map(row => row.candidateId)).toEqual(['same']);
        expect(request).toHaveBeenCalledTimes(3);
    });
});

describe('静态 TTML 目录', () => {
    async function sha(text: string) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
    }

    const signal = new AbortController().signal;
    const song = {id: 'one', title: 'Song', artists: ['Artist'], album: 'Album'};

    it('Lazulite 保留不同版本，等级不影响排序，错误更新不能覆盖可离线读取的目录', async () => {
        const entry = {...song, grade: 'B', url: '/data/ttml/one.ttml', duration: 180, sha256: await sha('<tt/>')};
        const text = JSON.stringify([entry, {...entry, id: 'two', grade: 'S', album: 'Live', duration: 189.12},
            {...entry, id: 'other', title: 'Unrelated'}]);
        const manifest = {version: 'v1', index: '/data/songs.json', sha256: await sha(text)};
        let stored: CatalogSnapshot | undefined;
        const cache = async (_id: string, value?: CatalogSnapshot) => {
            if (value) stored = value;
            return stored;
        };
        const provider = new CatalogLyricsProvider('lazulite', async input => {
            switch (String(input)) {
                case 'https://ttml.uzewt.de/data/manifest.json': return jsonResponse(manifest);
                case 'https://ttml.uzewt.de/data/songs.json': return new Response(text);
                case 'https://ttml.uzewt.de/data/ttml/one.ttml': return new Response('<tt/>');
                default: return new Response(null, {status: 404});
            }
        }, cache);
        const matches = await provider.search(query, signal);
        expect(matches.map(item => [item.candidateId, item.grade, item.durationMs]))
            .toEqual([['one', 'B', 180000], ['two', 'S', 189120]]);
        expect(await provider.fetch(matches[0], signal)).toEqual({kind: 'ttml', ttml: '<tt/>'});
        manifest.version = 'v2';
        manifest.sha256 = '0'.repeat(64);
        expect(await provider.search(query, signal, true)).toEqual(matches);
        expect(provider.usingCache).toBe(true);
        expect(stored?.version).toBe('v1');
        const offline = new CatalogLyricsProvider('lazulite', async () => new Response(null, {status: 404}), cache);
        expect(await offline.search(query, signal)).toEqual(matches);
        await expect(offline.search(query, AbortSignal.abort())).rejects.toMatchObject({name: 'AbortError'});
    });

    it('LunaBeat 区分目录和歌词路径，拒绝不一致的版本与损坏的歌词', async () => {
        const text = JSON.stringify({revision: '1', songs: [{...song, path: 'lyrics/01/song.ttml', sha256: await sha('<tt/>')}]});
        const manifest = {revision: '2', index: 'songs.json', indexSha256: await sha(text)};
        let content = 'damaged';
        const provider = new CatalogLyricsProvider('lunabeat', async input => {
            switch (String(input)) {
                case 'https://2755337087.github.io/ttml-hub/api/v1/manifest.json': return jsonResponse(manifest);
                case 'https://2755337087.github.io/ttml-hub/api/v1/songs.json': return new Response(text);
                case 'https://2755337087.github.io/ttml-hub/lyrics/01/song.ttml': return new Response(content);
                default: return new Response(null, {status: 404});
            }
        });
        await expect(provider.search(query, signal)).rejects.toThrow();
        manifest.revision = '1';
        const [match] = await provider.search(query, signal);
        expect(match.grade).toBeUndefined();
        expect(match.durationMs).toBeUndefined();
        await expect(provider.fetch(match, signal)).rejects.toThrow();
        content = '<tt/>';
        expect(await provider.fetch(match, signal)).toEqual({kind: 'ttml', ttml: content});
    });
});
