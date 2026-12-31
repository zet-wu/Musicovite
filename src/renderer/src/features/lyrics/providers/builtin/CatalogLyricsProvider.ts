import {t} from '@/shared/i18n';
import {normalizeVariants} from '../../domain/candidateMatching';
import type {LyricsCandidate, ProviderLyricsPayload, TrackLyricsQuery} from '../../domain/types';
import type {LyricsProvider} from '../LyricsProvider';
import {catalogCache, type CatalogSnapshot} from './CatalogCache';
import {fetchJson, fetchText, providerFetch, rankProviderCandidates, type LyricsFetch, type UnrankedLyricsCandidate} from './shared';

const catalogs = {
    lunabeat: {name: 'LunaBeat', manifest: 'https://2755337087.github.io/ttml-hub/api/v1/manifest.json'},
    lazulite: {name: 'Lazulite', manifest: 'https://ttml.uzewt.de/data/manifest.json'}
};
type CatalogId = keyof typeof catalogs;
const checkInterval = 6 * 60 * 60 * 1000;

async function verify(text: string, hash: string): Promise<void> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== hash) throw new Error(t('messages:catalogInvalid'));
}

function fileUrl(id: CatalogId, path: string): string {
    const valid = id === 'lunabeat' ? /^lyrics\/[\w/-]+\.ttml$/ : /^\/data\/ttml\/[\w-]+\.ttml$/;
    if (!valid.test(path)) throw new Error(t('messages:catalogInvalid'));
    return new URL(id === 'lunabeat' ? '../../' + path : path, catalogs[id].manifest).href;
}

async function parseCatalog(id: CatalogId, snapshot: CatalogSnapshot): Promise<UnrankedLyricsCandidate[]> {
    if (!Number.isFinite(snapshot.checkedAt) || typeof snapshot.version !== 'string' || typeof snapshot.text !== 'string') {
        throw new Error(t('messages:catalogInvalid'));
    }
    await verify(snapshot.text, snapshot.hash);
    const data = JSON.parse(snapshot.text);
    const songs = id === 'lunabeat' ? data?.songs : data;
    if (!Array.isArray(songs) || !songs.length || (id === 'lunabeat' && data.revision !== snapshot.version)) {
        throw new Error(t('messages:catalogInvalid'));
    }
    return songs.map(song => {
        const path = id === 'lunabeat' ? song?.path : song?.url;
        if (typeof song?.id !== 'string' || !song.id || typeof song.title !== 'string'
            || !Array.isArray(song.artists) || !song.artists.every((a: unknown) => typeof a === 'string')
            || typeof path !== 'string' || !/^[a-f0-9]{64}$/.test(song.sha256)) {
            throw new Error(t('messages:catalogInvalid'));
        }
        fileUrl(id, path);
        return {
            providerId: id, candidateId: song.id, title: song.title, artists: song.artists,
            album: typeof song.album === 'string' ? song.album : undefined,
            durationMs: id === 'lazulite' && Number.isFinite(song.duration) ? Math.round(song.duration * 1000) : undefined,
            grade: id === 'lazulite' && ['S', 'A', 'B', 'C'].includes(song.grade) ? song.grade : undefined,
            capabilities: {ttml: true}, providerData: {path, hash: song.sha256}
        };
    });
}

export class CatalogLyricsProvider implements LyricsProvider {
    readonly manualOnly = true;
    readonly displayName: string;
    private current?: {snapshot: CatalogSnapshot; songs: UnrankedLyricsCandidate[]};
    private refreshFailed = false;

    get usingCache(): boolean {
        return !!this.current && (this.refreshFailed || Date.now() - this.current.snapshot.checkedAt > checkInterval);
    }

    private refreshing?: Promise<void>;

    constructor(readonly id: CatalogId, private readonly request: LyricsFetch = providerFetch,
                private readonly cache = catalogCache) {
        this.displayName = catalogs[id].name;
    }

    private async update(signal: AbortSignal): Promise<void> {
        const url = catalogs[this.id].manifest;
        const manifest = await fetchJson<Record<string, unknown>>(this.request, url, signal);
        const luna = this.id === 'lunabeat';
        const version = luna ? manifest.revision : manifest.version;
        const hash = luna ? manifest.indexSha256 : manifest.sha256;
        if (typeof version !== 'string' || !version || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)
            || typeof manifest.index !== 'string' || manifest.index !== (luna ? 'songs.json' : '/data/songs.json')) {
            throw new Error(t('messages:catalogInvalid'));
        }
        const previous = this.current;
        const unchanged = previous?.snapshot.version === version && previous.snapshot.hash === hash;
        const text = unchanged ? previous.snapshot.text : await fetchText(this.request, new URL(manifest.index, url).href, signal);
        const snapshot = {version, hash, text, checkedAt: Date.now()};
        const songs = unchanged ? previous.songs : await parseCatalog(this.id, snapshot);
        signal.throwIfAborted();
        this.refreshFailed = false;
        this.current = {snapshot, songs};
        await this.cache(this.id, snapshot).catch(error => console.warn('歌词目录缓存写入失败', error));
    }

    async search(query: TrackLyricsQuery, signal: AbortSignal, refresh = false): Promise<LyricsCandidate[]> {
        signal.throwIfAborted();
        if (!this.current) {
            try {
                const snapshot = await this.cache(this.id);
                if (snapshot) this.current = {snapshot, songs: await parseCatalog(this.id, snapshot)};
            } catch (error) {
                console.warn('歌词目录缓存不可用', error);
            }
        }
        signal.throwIfAborted();
        if (!this.current || refresh) {
            if (this.refreshing) await this.refreshing;
            try {
                await this.update(signal);
            } catch (error) {
                if (signal.aborted || !this.current) throw error;
                this.refreshFailed = true;
            }
        } else if (!this.refreshing && this.usingCache) {
            this.refreshing = this.update(signal)
                .catch(error => { if (!signal.aborted) console.warn('歌词目录更新失败，继续使用缓存', error); })
                .finally(() => { this.refreshing = undefined; });
        }
        signal.throwIfAborted();
        const titles = normalizeVariants(query.title);
        const catalog = this.current;
        if (!catalog) throw new Error(t('messages:catalogInvalid'));
        const matches = catalog.songs.filter(song => {
            const title = song.title.normalize('NFKC').toLocaleLowerCase().trim();
            return titles.some(key => title === key || (key.length >= 2 && title.includes(key)));
        });
        return rankProviderCandidates(query, matches);
    }

    async fetch(candidate: LyricsCandidate, signal: AbortSignal): Promise<ProviderLyricsPayload> {
        const {path, hash} = candidate.providerData as {path: string; hash: string};
        const ttml = await fetchText(this.request, fileUrl(this.id, path), signal);
        await verify(ttml, hash);
        return {kind: 'ttml', ttml};
    }
}
