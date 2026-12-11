import {nativeT} from '../i18n/Translation';
/**
 * 音乐库缓存管理器
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {app} from 'electron';
import {NetworkFileAdapter} from '../network/NetworkFileAdapter';
import {normalizeLanguageCode, normalizeVocalTypeTag, resolveVocalType} from '../../utils/metadata';
import type {
    TrackCredits,
    VocalType,
    VocalTypeOverride,
    VocalTypeSource
} from '../../types/global';

export const CURRENT_METADATA_VERSION = 2;

export type LibrarySearchField =
    | 'title'
    | 'artist'
    | 'album'
    | 'composer'
    | 'lyricist'
    | 'arranger'
    | 'mixer'
    | 'fileName';

export const DEFAULT_SEARCH_FIELDS: LibrarySearchField[] = [
    'title',
    'artist',
    'album',
    'fileName'
];

export interface TrackData {
    title?: string;
    artist?: string;
    artists?: string[];
    album?: string;
    albumArtist?: string;
    year?: string | number;
    genre?: string | string[];
    duration?: number;
    credits?: TrackCredits;
    language?: string;
    vocalTypeTag?: VocalTypeOverride;
    vocalType?: VocalType;
    vocalTypeSource?: VocalTypeSource;
    metadataVersion?: number;
    cover?: { data: any } | null;

    [key: string]: any;
}

export interface CachedTrack {
    fileId: string;
    filePath: string;
    fileName: string;
    fileSize: number;
    lastModified: number;
    addedToCache: number;
    hasCover: boolean;
    title?: string;
    artist?: string;
    artists?: string[];
    album?: string;
    albumArtist?: string;
    credits?: TrackCredits;
    language?: string;
    vocalTypeTag?: VocalTypeOverride;
    vocalType?: VocalType;
    vocalTypeSource?: VocalTypeSource;
    vocalTypeOverride?: VocalTypeOverride;
    metadataVersion?: number;

    [key: string]: any;
}

export interface Playlist {
    id: string;
    name: string;
    description: string;
    trackIds: string[];
    manualTrackIds: string[];
    createdAt: number;
    updatedAt: number;
    coverFileName?: string;
    systemType?: 'favorites';
}

export interface ResolvedPlaylist extends Playlist {
    resolvedTrackCount: number;
    duration: number;
}

export interface GetTracksOptions {
    favorite?: boolean;
    albumId?: string;
    artistId?: string;
    genre?: string;
    year?: number;
    language?: string;
    vocalType?: VocalType;
}

export interface LibraryIndexClearSummary {
    clearedTrackCount: number;
    preservedPlaylistCount: number;
    preservedPlaylistReferenceCount: number;
    preservedIgnoredFileCount: number;
}

export const FAVORITES_PLAYLIST_ID = 'system:favorites';

interface CacheStatistics {
    totalTracks: number;
    totalSize: number;
    totalPlaylists: number;
    lastScanTime: number;
    scanDuration: number;
}

interface CacheData {
    version: 2;
    lastUpdated: number;
    scannedDirectories: string[];
    tracks: CachedTrack[];
    playlists: Playlist[];
    ignoredFiles: string[];
    vocalTypeOverrides: Record<string, VocalTypeOverride>;
    statistics: CacheStatistics;
}

interface ValidationResult {
    valid: boolean;
    reason?: string;
    stats?: any;
    error?: string;
}

interface ValidationProgress {
    current: number;
    total: number;
    valid: number;
    invalid: number;
    modified: number;
}

interface FileStat {
    size: number;
    mtime: Date;
}

const defaultCache: CacheData = {
    version: 2,
    lastUpdated: Date.now(),
    scannedDirectories: [],
    tracks: [],
    playlists: [],
    ignoredFiles: [],
    vocalTypeOverrides: {},
    statistics: {
        totalTracks: 0,
        totalSize: 0,
        totalPlaylists: 0,
        lastScanTime: 0,
        scanDuration: 0
    }
};

function createEmptyCredits(): TrackCredits {
    return {
        composer: [],
        lyricist: [],
        arranger: [],
        mixer: []
    };
}

function normalizeStringArray(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of values) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

function normalizeCredits(credits: unknown): TrackCredits {
    if (!credits || typeof credits !== 'object') {
        return createEmptyCredits();
    }
    const record = credits as Partial<TrackCredits>;
    return {
        composer: normalizeStringArray(record.composer),
        lyricist: normalizeStringArray(record.lyricist),
        arranger: normalizeStringArray(record.arranger),
        mixer: normalizeStringArray(record.mixer)
    };
}

export class LibraryCacheManager {
    private cacheFileName = 'music-library-cache.json';
    private cacheFilePath: string;
    private networkFileAdapter: NetworkFileAdapter | null;
    private cache: CacheData;
    private _saveTimer: NodeJS.Timeout | null = null;
    private _pendingSave = false;
    private cacheLoaded = false;
    private saveQueue: Promise<void> = Promise.resolve();

    constructor(networkFileAdapter: NetworkFileAdapter | null = null, cacheFilePath?: string) {
        this.networkFileAdapter = networkFileAdapter;
        this.cache = {
            ...defaultCache,
            scannedDirectories: [],
            tracks: [],
            playlists: [],
            ignoredFiles: [],
            vocalTypeOverrides: {},
            statistics: {...defaultCache.statistics}
        };
        this.ensureFavoritesPlaylist();

        if (cacheFilePath) {
            this.cacheFilePath = cacheFilePath;
        } else {
            this.cacheFilePath = path.join(app.getPath('userData'), this.cacheFileName);
        }
    }

    canonicalizePath(filePath: string): string {
        if (!filePath) return '';
        if (this.isNetworkPath(filePath)) {
            return filePath.replace(/\\/g, '/').trim();
        }
        const normalized = path.normalize(filePath);
        return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    }

    generateFileId(filePath: string, stats: FileStat): string {
        let timestamp = stats.mtime.getTime();
        if (this.isNetworkPath(filePath)) {
            timestamp = Math.floor(timestamp / 1000) * 1000;
        }
        return crypto.createHash('md5').update(`${filePath}_${stats.size}_${timestamp}`).digest('hex');
    }

    isNetworkPath(filePath: string): boolean {
        return !!(filePath && filePath.startsWith('network://'));
    }

    async loadCache(): Promise<void> {
        try {
            try {
                await fs.promises.access(this.cacheFilePath);
            } catch (error: any) {
                if (error?.code !== 'ENOENT') throw error;
                console.log('🔄 LibraryCacheManager: 缓存文件不存在，使用默认缓存');
                this.cacheLoaded = true;
                return;
            }

            const data = await fs.promises.readFile(this.cacheFilePath, 'utf8');
            const cacheData = JSON.parse(data);
            this.cache = this.validateCacheData(cacheData);
            this.ensureFavoritesPlaylist();
            this.cacheLoaded = true;
            console.log(`✅ LibraryCacheManager: 加载缓存成功，共 ${this.cache.tracks.length} 首歌曲`);
        } catch (error) {
            console.error('❌ LibraryCacheManager: 加载缓存失败:', error);
            throw new Error(`音乐库缓存加载失败，已阻止空缓存覆盖原文件: ${(error as Error).message}`);
        }
    }

    private validateCacheData(data: any): CacheData {
        if (data?.version !== 1 && data?.version !== 2) {
            throw new Error(nativeT('errors:unsupportedLibraryVersion'));
        }
        if (!Array.isArray(data.tracks) || !Array.isArray(data.playlists)
            || !Array.isArray(data.scannedDirectories) || !Array.isArray(data.ignoredFiles)
            || !data.scannedDirectories.every((p: unknown) => typeof p === 'string')
            || !data.ignoredFiles.every((p: unknown) => typeof p === 'string')) {
            throw new Error(nativeT('errors:invalidLibraryData'));
        }
        for (const track of data.tracks) {
            if (!track || typeof track.fileId !== 'string' || !track.fileId
                || typeof track.filePath !== 'string' || !track.filePath) {
                throw new Error(nativeT('errors:invalidLibraryTrack'));
            }
        }
        const ids = new Set<string>();
        for (const playlist of data.playlists) {
            if (!playlist || typeof playlist.id !== 'string' || !playlist.id || ids.has(playlist.id)
                || typeof playlist.name !== 'string'
                || !Array.isArray(playlist.trackIds) || !Array.isArray(playlist.manualTrackIds)
                || ![...playlist.trackIds, ...playlist.manualTrackIds].every((id: unknown) => typeof id === 'string')
                || (playlist.systemType !== undefined && (playlist.systemType !== 'favorites' || playlist.id !== FAVORITES_PLAYLIST_ID))) {
                throw new Error(nativeT('errors:invalidLibraryPlaylist'));
            }
            ids.add(playlist.id);
        }

        const vocalTypeOverrides: Record<string, VocalTypeOverride> = {};
        if (data.vocalTypeOverrides && typeof data.vocalTypeOverrides === 'object' && !Array.isArray(data.vocalTypeOverrides)) {
            for (const [key, value] of Object.entries(data.vocalTypeOverrides)) {
                const normalized = normalizeVocalTypeTag(value);
                if (typeof key === 'string' && key.trim() && normalized) {
                    vocalTypeOverrides[this.canonicalizePath(key)] = normalized;
                }
            }
        }

        // 兼容 version 1 -> 2 无损迁移；描述与时间可缺省，统计从当前索引重算，不影响用户歌单加载。
        return {
            ...data,
            version: 2,
            lastUpdated: Number.isFinite(data.lastUpdated) ? data.lastUpdated : 0,
            vocalTypeOverrides,
            playlists: data.playlists.map((playlist: Playlist) => ({
                ...playlist,
                description: typeof playlist.description === 'string' ? playlist.description : '',
                createdAt: Number.isFinite(playlist.createdAt) ? playlist.createdAt : 0,
                updatedAt: Number.isFinite(playlist.updatedAt) ? playlist.updatedAt : 0
            })),
            statistics: {
                ...data.statistics,
                totalTracks: data.tracks.length,
                totalSize: data.tracks.reduce((total: number, track: CachedTrack) => total + (Number.isFinite(track.fileSize) && track.fileSize > 0 ? track.fileSize : 0), 0),
                totalPlaylists: data.playlists.filter((playlist: Playlist) => playlist.id !== FAVORITES_PLAYLIST_ID).length,
                lastScanTime: Number.isFinite(data.statistics?.lastScanTime) ? data.statistics.lastScanTime : 0,
                scanDuration: Number.isFinite(data.statistics?.scanDuration) ? data.statistics.scanDuration : 0
            }
        };
    }

    async saveCache(): Promise<void> {
        if (!this.cacheLoaded) {
            throw new Error('音乐库缓存尚未加载，拒绝覆盖磁盘数据');
        }

        const saveOperation = this.saveQueue.then(() => this.persistCache());
        this.saveQueue = saveOperation.catch(() => undefined);
        return saveOperation;
    }

    private async persistCache(): Promise<void> {
        this.cache.statistics.totalTracks = this.cache.tracks.length;
        this.cache.statistics.totalPlaylists = this.getUserPlaylists().length;
        this.cache.lastUpdated = Date.now();

        const temporaryPath = `${this.cacheFilePath}.tmp`;
        const backupPath = `${this.cacheFilePath}.bak`;
        try {
            await fs.promises.writeFile(temporaryPath, JSON.stringify(this.cache), 'utf8');
            try {
                await fs.promises.copyFile(this.cacheFilePath, backupPath);
            } catch (error: any) {
                if (error?.code !== 'ENOENT') throw error;
            }
            await fs.promises.rename(temporaryPath, this.cacheFilePath);
        } catch (error) {
            await fs.promises.rm(temporaryPath, {force: true}).catch(() => undefined);
            console.error('❌ LibraryCacheManager: 保存缓存失败:', error);
            throw error;
        }
    }

    scheduleSave(delay = 2000): void {
        this._pendingSave = true;
        if (this._saveTimer) clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(async () => {
            if (this._pendingSave) {
                this._pendingSave = false;
                await this.saveCache().catch(console.error);
            }
        }, delay);
    }

    private async validateTrack(track: CachedTrack): Promise<ValidationResult> {
        if (this.isNetworkPath(track.filePath)) {
            return this.validateNetworkTrack(track);
        }
        try {
            await fs.promises.access(track.filePath);
            const stats = await fs.promises.stat(track.filePath);
            const currentId = this.generateFileId(track.filePath, stats);
            if (currentId !== track.fileId) {
                return {valid: false, reason: 'file_modified', stats};
            }
            return {valid: true};
        } catch {
            return {valid: false, reason: 'file_not_found'};
        }
    }

    private async validateNetworkTrack(track: CachedTrack): Promise<ValidationResult> {
        try {
            if (!this.networkFileAdapter) {
                return {valid: true, reason: 'network_adapter_unavailable'};
            }
            const exists = await this.networkFileAdapter.exists(track.filePath);
            if (!exists) return {valid: false, reason: 'network_file_not_found'};

            const stats = await this.networkFileAdapter.stat(track.filePath);
            const currentId = this.generateFileId(track.filePath, stats as FileStat);
            if (currentId !== track.fileId) {
                return {valid: false, reason: 'network_file_modified', stats};
            }
            return {valid: true};
        } catch (error: any) {
            if (error.code === 'NETWORK_DRIVE_DISCONNECTED') {
                return {valid: true, reason: 'network_disconnected'};
            }
            return {valid: false, reason: 'network_access_error', error: error.message};
        }
    }

    async validateCachedTracks(
        progressCallback?: (p: ValidationProgress) => void
    ): Promise<{
        valid: CachedTrack[];
        invalid: { track: CachedTrack; reason: string }[];
        modified: { track: CachedTrack; stats: any }[];
        outdatedMetadata: CachedTrack[];
    }> {
        const validTracks: CachedTrack[] = [];
        const invalidTracks: { track: CachedTrack; reason: string }[] = [];
        const modifiedTracks: { track: CachedTrack; stats: any }[] = [];
        const outdatedMetadataTracks: CachedTrack[] = [];
        const CONCURRENCY = 20;
        const tracks = this.cache.tracks;
        let completed = 0;

        for (let i = 0; i < tracks.length; i += CONCURRENCY) {
            const batch = tracks.slice(i, i + CONCURRENCY);
            const results = await Promise.all(batch.map(t => this.validateTrack(t)));

            for (let j = 0; j < batch.length; j++) {
                const track = batch[j];
                const v = results[j];
                if (v.valid) {
                    validTracks.push(track);
                    if (track.metadataVersion !== CURRENT_METADATA_VERSION && v.reason !== 'network_disconnected') {
                        outdatedMetadataTracks.push(track);
                    }
                } else if (v.reason === 'file_modified' || v.reason === 'network_file_modified') {
                    modifiedTracks.push({track, stats: v.stats});
                } else {
                    invalidTracks.push({track, reason: v.reason!});
                }
                completed++;
                progressCallback?.({
                    current: completed,
                    total: tracks.length,
                    valid: validTracks.length,
                    invalid: invalidTracks.length,
                    modified: modifiedTracks.length
                });
            }
        }
        return {
            valid: validTracks,
            invalid: invalidTracks,
            modified: modifiedTracks,
            outdatedMetadata: outdatedMetadataTracks
        };
    }

    /**
     * 当同一文件路径的 fileId 因标签修改而变化时，迁移所有歌单与收藏中的引用
     */
    private migrateTrackFileId(oldFileId: string, newFileId: string): void {
        if (!oldFileId || !newFileId || oldFileId === newFileId) return;
        for (const playlist of this.cache.playlists || []) {
            let changed = false;
            if (Array.isArray(playlist.trackIds) && playlist.trackIds.includes(oldFileId)) {
                playlist.trackIds = Array.from(new Set(
                    playlist.trackIds.map(id => (id === oldFileId ? newFileId : id))
                ));
                changed = true;
            }
            if (Array.isArray(playlist.manualTrackIds) && playlist.manualTrackIds.includes(oldFileId)) {
                playlist.manualTrackIds = Array.from(new Set(
                    playlist.manualTrackIds.map(id => (id === oldFileId ? newFileId : id))
                ));
                changed = true;
            }
            if (changed) {
                playlist.updatedAt = Date.now();
            }
        }
    }

    addTrack(trackData: TrackData, filePath: string, stats: FileStat): CachedTrack | null {
        if (this.isFileIgnored(filePath)) return null;

        const fileId = this.generateFileId(filePath, stats);
        let lastModified = stats.mtime.getTime();
        if (this.isNetworkPath(filePath)) lastModified = Math.floor(lastModified / 1000) * 1000;

        const {cover, ...trackDataWithoutCover} = trackData;
        const normalizedLanguage = normalizeLanguageCode(trackDataWithoutCover.language);
        const normalizedVocalTag = normalizeVocalTypeTag(trackDataWithoutCover.vocalTypeTag);
        const manualOverride = this.getVocalTypeOverride(filePath);
        const {vocalType, vocalTypeSource} = resolveVocalType(normalizedVocalTag, normalizedLanguage, manualOverride);
        const normalizedArtists = normalizeStringArray(trackDataWithoutCover.artists);
        const displayArtist = typeof trackDataWithoutCover.artist === 'string' ? trackDataWithoutCover.artist : '';

        const cacheTrack: CachedTrack = {
            fileId,
            filePath,
            fileName: path.basename(filePath),
            fileSize: stats.size,
            lastModified,
            addedToCache: Date.now(),
            ...trackDataWithoutCover,
            artists: normalizedArtists.length > 0 ? normalizedArtists : (displayArtist ? [displayArtist] : []),
            credits: normalizeCredits(trackDataWithoutCover.credits),
            language: normalizedLanguage,
            vocalTypeTag: normalizedVocalTag,
            vocalType,
            vocalTypeSource,
            ...(manualOverride ? {vocalTypeOverride: manualOverride} : {}),
            metadataVersion: trackDataWithoutCover.metadataVersion ?? CURRENT_METADATA_VERSION,
            hasCover: !!(cover && (cover as any).data)
        };

        const existingIndex = this.cache.tracks.findIndex(t => t.filePath === filePath);
        if (existingIndex !== -1) {
            const oldFileId = this.cache.tracks[existingIndex].fileId;
            this.cache.tracks[existingIndex] = cacheTrack;
            if (oldFileId && oldFileId !== fileId) {
                this.migrateTrackFileId(oldFileId, fileId);
            }
        } else {
            this.cache.tracks.push(cacheTrack);
            console.log(`➕ LibraryCacheManager: 添加缓存文件 - ${trackData.title}`);
        }
        return cacheTrack;
    }

    addTracks(tracksData: { trackData: TrackData; filePath: string; stats: FileStat }[]): CachedTrack[] {
        const added: CachedTrack[] = [];
        for (const {trackData, filePath, stats} of tracksData) {
            const t = this.addTrack(trackData, filePath, stats);
            if (t) added.push(t);
        }
        return added;
    }

    getVocalTypeOverride(filePath: string): VocalTypeOverride | undefined {
        const key = this.canonicalizePath(filePath);
        if (!key) return undefined;
        return this.cache.vocalTypeOverrides?.[key];
    }

    setVocalTypeOverride(filePath: string, override: VocalTypeOverride | null): CachedTrack | null {
        const key = this.canonicalizePath(filePath);
        if (!key) return null;
        if (!this.cache.vocalTypeOverrides) {
            this.cache.vocalTypeOverrides = {};
        }

        const normalized = override ? normalizeVocalTypeTag(override) : undefined;
        if (normalized) {
            this.cache.vocalTypeOverrides[key] = normalized;
        } else {
            delete this.cache.vocalTypeOverrides[key];
        }

        const track = this.cache.tracks.find(t => this.canonicalizePath(t.filePath) === key);
        if (track) {
            const {vocalType, vocalTypeSource} = resolveVocalType(track.vocalTypeTag, track.language, normalized);
            track.vocalType = vocalType;
            track.vocalTypeSource = vocalTypeSource;
            if (normalized) {
                track.vocalTypeOverride = normalized;
            } else {
                delete track.vocalTypeOverride;
            }
        }
        this.cache.lastUpdated = Date.now();
        return track ? this.enrichTrack(track) : null;
    }

    setVocalTypeOverrides(filePaths: string[], override: VocalTypeOverride | null): CachedTrack[] {
        const updated: CachedTrack[] = [];
        for (const filePath of filePaths) {
            const track = this.setVocalTypeOverride(filePath, override);
            if (track) updated.push(track);
        }
        return updated;
    }

    removeInvalidTracks(invalidTracks: { track: CachedTrack }[]): number {
        const count = invalidTracks.length;
        const paths = new Set(invalidTracks.map(i => i.track.filePath));
        this.cache.tracks = this.cache.tracks.filter(t => !paths.has(t.filePath));
        return count;
    }

    removeTrack(trackFileId: string): CachedTrack {
        const index = this.cache.tracks.findIndex(t => t.fileId === trackFileId);
        if (index === -1) throw new Error('歌曲不存在');

        const track = this.cache.tracks[index];
        this.cache.tracks.splice(index, 1);
        console.log(`🗑️ LibraryCacheManager: 从音乐库删除歌曲 - ${track.title}`);

        this.addToIgnoreList(track.filePath);

        if (Array.isArray(this.cache.playlists)) {
            for (const playlist of this.cache.playlists) {
                if (Array.isArray(playlist.trackIds)) {
                    const i = playlist.trackIds.indexOf(trackFileId);
                    if (i !== -1) {
                        playlist.trackIds.splice(i, 1);
                        playlist.manualTrackIds = (playlist.manualTrackIds || [])
                            .filter(id => id !== trackFileId);
                        playlist.updatedAt = Date.now();
                    }
                }
            }
        }
        return track;
    }

    removeTracksFromIndex(trackFileIds: string[]): number {
        const removedIds = new Set(trackFileIds);
        const before = this.cache.tracks.length;
        this.cache.tracks = this.cache.tracks.filter(track => !removedIds.has(track.fileId));
        for (const playlist of this.cache.playlists || []) {
            playlist.trackIds = (playlist.trackIds || []).filter(id => !removedIds.has(id));
            playlist.manualTrackIds = (playlist.manualTrackIds || []).filter(id => !removedIds.has(id));
        }
        return before - this.cache.tracks.length;
    }

    parseDriveId(filePath: string): string | null {
        if (!this.isNetworkPath(filePath)) return null;
        const match = filePath.match(/^network:\/\/([^/]+)/);
        return match ? match[1] : null;
    }

    getTracksByDrive(driveId: string): CachedTrack[] {
        if (!Array.isArray(this.cache.tracks)) {
            this.cache.tracks = [];
            return [];
        }
        const favoriteIds = new Set(this.getFavoritesPlaylist().trackIds);
        return this.cache.tracks
            .filter(t => this.parseDriveId(t.filePath) === driveId)
            .map(track => this.enrichTrack(track, favoriteIds));
    }

    removeTracksByDrive(driveId: string): number {
        if (!Array.isArray(this.cache.tracks)) {
            this.cache.tracks = [];
            return 0;
        }
        const before = this.cache.tracks.length;
        const removed = this.cache.tracks.filter(t => this.parseDriveId(t.filePath) === driveId);
        const removedIds = new Set(removed.map(t => t.fileId));
        this.cache.tracks = this.cache.tracks.filter(t => this.parseDriveId(t.filePath) !== driveId);

        if (removed.length > 0) {
            for (const playlist of this.cache.playlists || []) {
                if (Array.isArray(playlist.trackIds)) {
                    const lenBefore = playlist.trackIds.length;
                    playlist.trackIds = playlist.trackIds.filter(id => !removedIds.has(id));
                    playlist.manualTrackIds = (playlist.manualTrackIds || [])
                        .filter(id => !removedIds.has(id));
                    if (playlist.trackIds.length !== lenBefore) playlist.updatedAt = Date.now();
                }
            }
        }
        return before - this.cache.tracks.length;
    }

    getScannedDirectories(): string[] {
        return this.cache.scannedDirectories || [];
    }

    updateScannedDirectories(dirs: string[]): void {
        this.cache.scannedDirectories = dirs;
    }

    addScannedDirectory(directoryPath: string): void {
        if (!this.cache.scannedDirectories.includes(directoryPath)) {
            this.cache.scannedDirectories.push(directoryPath);
        }
    }

    updateScanStatistics(lastScanTime: number, scanDuration: number): void {
        if (!this.cache.statistics) {
            this.cache.statistics = {totalTracks: 0, totalSize: 0, totalPlaylists: 0, lastScanTime: 0, scanDuration: 0};
        }
        this.cache.statistics.lastScanTime = lastScanTime;
        this.cache.statistics.scanDuration = scanDuration;
    }

    async clearLibraryIndex(): Promise<LibraryIndexClearSummary> {
        const summary: LibraryIndexClearSummary = {
            clearedTrackCount: this.cache.tracks.length,
            preservedPlaylistCount: this.cache.playlists.length,
            preservedPlaylistReferenceCount: this.cache.playlists.reduce(
                (total, playlist) => total + playlist.trackIds.length,
                0
            ),
            preservedIgnoredFileCount: this.cache.ignoredFiles.length
        };

        this.cache = {
            version: 2,
            lastUpdated: Date.now(),
            scannedDirectories: [],
            tracks: [],
            playlists: this.cache.playlists || [],
            ignoredFiles: this.cache.ignoredFiles || [],
            vocalTypeOverrides: this.cache.vocalTypeOverrides || {},
            statistics: {totalTracks: 0, totalSize: 0, totalPlaylists: 0, lastScanTime: 0, scanDuration: 0}
        };
        await this.saveCache();
        return summary;
    }

    private enrichTrack(track: CachedTrack, favoriteIds?: Set<string>): CachedTrack {
        const manualOverride = this.getVocalTypeOverride(track.filePath);
        const normalizedLanguage = normalizeLanguageCode(track.language);
        const normalizedVocalTag = normalizeVocalTypeTag(track.vocalTypeTag);
        const {vocalType, vocalTypeSource} = resolveVocalType(normalizedVocalTag, normalizedLanguage, manualOverride);
        const normalizedArtists = normalizeStringArray(track.artists);
        const displayArtist = typeof track.artist === 'string' ? track.artist : '';

        return {
            ...track,
            artists: normalizedArtists.length > 0 ? normalizedArtists : (displayArtist ? [displayArtist] : []),
            credits: normalizeCredits(track.credits),
            language: normalizedLanguage,
            vocalTypeTag: normalizedVocalTag,
            vocalType,
            vocalTypeSource,
            ...(manualOverride ? {vocalTypeOverride: manualOverride} : {vocalTypeOverride: undefined}),
            ...(favoriteIds ? {favorite: favoriteIds.has(track.fileId)} : {})
        };
    }

    getAllTracks(): CachedTrack[] {
        return this.cache.tracks;
    }

    getTracks(options: GetTracksOptions = {}): CachedTrack[] {
        const favoriteIds = new Set(this.getFavoritesPlaylist().trackIds);
        return this.cache.tracks
            .map((track) => this.enrichTrack(track, favoriteIds))
            .filter((track) => {
                if (options.favorite !== undefined && track.favorite !== options.favorite) return false;
                if (options.albumId !== undefined && (track as any).albumId !== options.albumId) return false;
                if (options.artistId !== undefined && (track as any).artistId !== options.artistId) return false;
                if (options.genre !== undefined && (track as any).genre !== options.genre) return false;
                if (options.year !== undefined && (track as any).year !== options.year) return false;
                if (options.language !== undefined && track.language !== normalizeLanguageCode(options.language)) return false;
                if (options.vocalType !== undefined && track.vocalType !== options.vocalType) return false;
                return true;
            });
    }

    updateTrackInCache(filePath: string, updatedData: Partial<CachedTrack>, newStats?: FileStat): boolean {
        const idx = this.cache.tracks.findIndex(t => t.filePath === filePath);
        if (idx === -1) return false;
        const track = this.cache.tracks[idx];
        const oldFileId = track.fileId;
        Object.assign(track, updatedData);

        if (updatedData.artists !== undefined) {
            const normalizedArtists = normalizeStringArray(updatedData.artists);
            track.artists = normalizedArtists.length > 0
                ? normalizedArtists
                : (track.artist ? [track.artist] : []);
        } else if (updatedData.artist !== undefined && (!Array.isArray(track.artists) || track.artists.length === 0)) {
            track.artists = updatedData.artist ? [updatedData.artist] : [];
        }
        if (updatedData.credits !== undefined) {
            track.credits = normalizeCredits(updatedData.credits);
        }
        if (updatedData.language !== undefined) {
            track.language = normalizeLanguageCode(updatedData.language);
        }
        if (updatedData.vocalTypeTag !== undefined) {
            track.vocalTypeTag = normalizeVocalTypeTag(updatedData.vocalTypeTag);
        }

        const manualOverride = this.getVocalTypeOverride(filePath);
        const {vocalType, vocalTypeSource} = resolveVocalType(track.vocalTypeTag, track.language, manualOverride);
        track.vocalType = vocalType;
        track.vocalTypeSource = vocalTypeSource;

        if (newStats) {
            const newFileId = this.generateFileId(filePath, newStats);
            track.fileId = newFileId;
            track.fileSize = newStats.size;
            track.lastModified = this.isNetworkPath(filePath)
                ? Math.floor(newStats.mtime.getTime() / 1000) * 1000
                : newStats.mtime.getTime();
            if (oldFileId && oldFileId !== newFileId) {
                this.migrateTrackFileId(oldFileId, newFileId);
            }
        } else if (updatedData.lastModified !== undefined) {
            track.lastModified = this.isNetworkPath(filePath)
                ? Math.floor(updatedData.lastModified / 1000) * 1000
                : updatedData.lastModified;
        } else {
            track.lastModified = Date.now();
        }
        this.cache.lastUpdated = Date.now();
        return true;
    }

    searchTracks(query: string, fields?: LibrarySearchField[]): CachedTrack[] {
        const tracks = this.getTracks();
        if (!query?.trim()) return tracks;
        const term = query.trim().toLowerCase();
        const activeFields = Array.isArray(fields) && fields.length > 0
            ? new Set(fields)
            : new Set<LibrarySearchField>(DEFAULT_SEARCH_FIELDS);

        return tracks.filter(t => {
            if (activeFields.has('title') && t.title?.toLowerCase().includes(term)) return true;
            if (activeFields.has('artist')) {
                if (t.artist?.toLowerCase().includes(term)) return true;
                if (Array.isArray(t.artists) && t.artists.some(a => a.toLowerCase().includes(term))) return true;
            }
            if (activeFields.has('album') && t.album?.toLowerCase().includes(term)) return true;
            if (activeFields.has('fileName') && t.fileName?.toLowerCase().includes(term)) return true;
            if (activeFields.has('composer') && t.credits?.composer?.some(c => c.toLowerCase().includes(term))) return true;
            if (activeFields.has('lyricist') && t.credits?.lyricist?.some(c => c.toLowerCase().includes(term))) return true;
            if (activeFields.has('arranger') && t.credits?.arranger?.some(c => c.toLowerCase().includes(term))) return true;
            if (activeFields.has('mixer') && t.credits?.mixer?.some(c => c.toLowerCase().includes(term))) return true;
            return false;
        });
    }

    updateStatistics(stats: Partial<CacheStatistics>): void {
        Object.assign(this.cache.statistics, stats);
    }

    getStatistics(): CacheStatistics {
        return this.cache.statistics;
    }

    getTrackByFileId(fileId: string): CachedTrack | undefined {
        const track = this.cache.tracks.find(t => t.fileId === fileId);
        return track ? this.enrichTrack(track) : undefined;
    }

    getTrackByPath(filePath: string): CachedTrack | undefined {
        const track = this.cache.tracks.find(t => t.filePath === filePath);
        return track ? this.enrichTrack(track) : undefined;
    }

    // 歌单管理
    createPlaylist(name: string, description = ''): Playlist {
        if (!name?.trim()) throw new Error('歌单名称不能为空');
        if (this.getUserPlaylists().find(p => p.name === name.trim())) throw new Error('歌单名称已存在');

        const playlist: Playlist = {
            id: crypto.randomUUID(),
            name: name.trim(),
            description: description.trim(),
            trackIds: [],
            manualTrackIds: [],
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        this.cache.playlists.push(playlist);
        console.log(`✅ LibraryCacheManager: 创建歌单 - ${playlist.name}`);
        return playlist;
    }

    deletePlaylist(playlistId: string): boolean {
        this.assertUserManagedPlaylist(playlistId);
        if (!Array.isArray(this.cache.playlists)) {
            this.cache.playlists = [];
            return false;
        }
        const idx = this.cache.playlists.findIndex(p => p.id === playlistId);
        if (idx === -1) throw new Error('歌单不存在');
        const name = this.cache.playlists[idx].name;
        this.cache.playlists.splice(idx, 1);
        console.log(`🗑️ LibraryCacheManager: 删除歌单 - ${name}`);
        return true;
    }

    renamePlaylist(playlistId: string, newName: string, description = ''): Playlist {
        this.assertUserManagedPlaylist(playlistId);
        if (!newName?.trim()) throw new Error('歌单名称不能为空');
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        if (this.getUserPlaylists().find(p => p.id !== playlistId && p.name === newName.trim())) {
            throw new Error('歌单名称已存在');
        }
        const oldName = playlist.name;
        playlist.name = newName.trim();
        playlist.description = description.trim();
        playlist.updatedAt = Date.now();
        console.log(`✏️ LibraryCacheManager: 重命名歌单 - ${oldName} -> ${playlist.name}`);
        return playlist;
    }

    addTrackToPlaylist(playlistId: string, trackFileId: string): Playlist {
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        const track = this.cache.tracks.find(t => t.fileId === trackFileId);
        if (!track) throw new Error('歌曲不存在');
        if (!Array.isArray(playlist.trackIds)) playlist.trackIds = [];
        if (!Array.isArray(playlist.manualTrackIds)) playlist.manualTrackIds = [];
        if (playlist.manualTrackIds.includes(trackFileId)) throw Object.assign(new Error('PLAYLIST_TRACK_ALREADY_EXISTS'), {code: 'PLAYLIST_TRACK_ALREADY_EXISTS'});
        if (!playlist.trackIds.includes(trackFileId)) playlist.trackIds.push(trackFileId);
        if (!playlist.manualTrackIds.includes(trackFileId)) playlist.manualTrackIds.push(trackFileId);
        playlist.updatedAt = Date.now();
        console.log(`➕ LibraryCacheManager: 添加歌曲到歌单 - ${track.title} -> ${playlist.name}`);
        return playlist;
    }

    removeTrackFromPlaylist(playlistId: string, trackFileId: string): Playlist {
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        if (!Array.isArray(playlist.trackIds)) {
            playlist.trackIds = [];
            throw new Error('歌曲不在歌单中');
        }
        const idx = playlist.trackIds.indexOf(trackFileId);
        if (idx === -1) throw new Error('歌曲不在歌单中');
        playlist.trackIds.splice(idx, 1);
        playlist.manualTrackIds = (playlist.manualTrackIds || []).filter(id => id !== trackFileId);
        playlist.updatedAt = Date.now();
        return playlist;
    }

    reorderPlaylistTracks(playlistId: string, trackIds: string[]): Playlist {
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        playlist.trackIds = trackIds;
        playlist.manualTrackIds = trackIds.filter(id => (playlist.manualTrackIds || []).includes(id));
        playlist.updatedAt = Date.now();
        return playlist;
    }

    addManualTracksToPlaylist(playlistId: string, trackIds: string[]): Playlist {
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        if (!Array.isArray(playlist.manualTrackIds)) playlist.manualTrackIds = [];
        playlist.manualTrackIds = Array.from(new Set([...playlist.manualTrackIds, ...trackIds]));
        playlist.trackIds = Array.from(new Set([...playlist.trackIds, ...trackIds]));
        playlist.updatedAt = Date.now();
        return playlist;
    }

    setPlaylistMaterializedTracks(playlistId: string, bindingTrackIds: string[]): Playlist {
        const playlist = this.getPlaylistById(playlistId);
        if (!playlist) throw new Error('歌单不存在');
        playlist.trackIds = Array.from(new Set([
            ...(playlist.manualTrackIds || []),
            ...bindingTrackIds
        ]));
        playlist.updatedAt = Date.now();
        return playlist;
    }

    getPlaylistById(playlistId: string): Playlist | undefined {
        return this.cache.playlists?.find(p => p.id === playlistId);
    }

    getAllPlaylists(): ResolvedPlaylist[] {
        const availableTracks = new Map(this.cache.tracks.map(track => [track.fileId, track]));
        return this.getUserPlaylists().map((playlist) => {
            const resolvedTracks = playlist.trackIds
                .map(trackId => availableTracks.get(trackId))
                .filter((track): track is CachedTrack => Boolean(track));
            const coverImage = this.getPlaylistCover(playlist.id);
            return {
                ...playlist,
                ...(coverImage ? {coverImage} : {}),
                trackIds: [...playlist.trackIds],
                resolvedTrackCount: resolvedTracks.length,
                duration: resolvedTracks.reduce((total, track) => {
                    const duration = Number(track.duration || 0);
                    return total + (Number.isFinite(duration) && duration > 0 ? duration : 0);
                }, 0)
            };
        });
    }

    updatePlaylistCover(playlistId: string, coverFileName: string): boolean {
        this.assertUserManagedPlaylist(playlistId);
        const playlist = this.cache.playlists?.find(p => p.id === playlistId);
        if (!playlist) return false;
        playlist.coverFileName = coverFileName;
        playlist.updatedAt = Date.now();
        return true;
    }

    getPlaylistCover(playlistId: string): string | null {
        const playlist = this.cache.playlists?.find(p => p.id === playlistId);
        if (playlist?.systemType === 'favorites') return null;
        if (!playlist?.coverFileName) return null;
        if (path.basename(playlist.coverFileName) !== playlist.coverFileName) return null;
        return path.join(app.getPath('userData'), 'PlaylistCovers', playlist.coverFileName);
    }

    getPlaylistCoverFileName(playlistId: string): string | null {
        const playlist = this.cache.playlists?.find(p => p.id === playlistId);
        if (playlist?.systemType === 'favorites') return null;
        return playlist?.coverFileName ?? null;
    }

    removePlaylistCover(playlistId: string): boolean {
        this.assertUserManagedPlaylist(playlistId);
        const playlist = this.cache.playlists?.find(p => p.id === playlistId);
        if (!playlist) return false;
        delete playlist.coverFileName;
        playlist.updatedAt = Date.now();
        return true;
    }

    getCacheStatistics(): any {
        const tracks = Array.isArray(this.cache.tracks) ? this.cache.tracks : [];
        const playlists = this.getUserPlaylists();
        const scannedDirectories = Array.isArray(this.cache.scannedDirectories) ? this.cache.scannedDirectories : [];
        const statistics = (this.cache as any).statistics || {};
        return {
            ...statistics,
            totalTracks: tracks.length,
            totalPlaylists: playlists.length,
            totalSize: tracks.reduce((sum, track) => sum + ((track as any).fileSize || 0), 0),
            scannedDirectories: scannedDirectories.length,
            cacheAge: Date.now() - (this.cache.lastUpdated || Date.now())
        };
    }

    cleanupPlaylistTracks(): number {
        return this.cleanupPlaylistReferences();
    }

    cleanupPlaylistReferences(): number {
        const validIds = new Set(this.cache.tracks.map(t => t.fileId));
        let cleaned = 0;
        for (const playlist of this.cache.playlists || []) {
            if (!Array.isArray(playlist.trackIds)) {
                playlist.trackIds = [];
                continue;
            }
            const before = playlist.trackIds.length;
            playlist.trackIds = playlist.trackIds.filter(id => validIds.has(id));
            playlist.manualTrackIds = (playlist.manualTrackIds || []).filter(id => validIds.has(id));
            const delta = before - playlist.trackIds.length;
            if (delta > 0) {
                cleaned += delta;
                playlist.updatedAt = Date.now();
            }
        }
        return cleaned;
    }

    // 忽略列表
    isFileIgnored(filePath: string): boolean {
        if (!Array.isArray(this.cache.ignoredFiles)) {
            this.cache.ignoredFiles = [];
            return false;
        }
        return this.cache.ignoredFiles.includes(filePath);
    }

    addToIgnoreList(filePath: string): void {
        if (!this.cache.ignoredFiles.includes(filePath)) this.cache.ignoredFiles.push(filePath);
    }

    removeFromIgnoreList(filePath: string): boolean {
        if (!Array.isArray(this.cache.ignoredFiles)) {
            this.cache.ignoredFiles = [];
            return false;
        }
        const idx = this.cache.ignoredFiles.indexOf(filePath);
        if (idx !== -1) {
            this.cache.ignoredFiles.splice(idx, 1);
            return true;
        }
        return false;
    }

    clearIgnoreList(): void {
        this.cache.ignoredFiles = [];
    }

    getIgnoreList(): string[] {
        return [...this.cache.ignoredFiles];
    }

    setTrackFavorite(trackFileId: string, favorite: boolean): boolean {
        if (!this.getTrackByFileId(trackFileId)) {
            throw new Error('歌曲不存在');
        }

        const playlist = this.getFavoritesPlaylist();
        const existingIndex = playlist.trackIds.indexOf(trackFileId);
        if (favorite && existingIndex === -1) {
            playlist.trackIds.push(trackFileId);
            playlist.updatedAt = Date.now();
        } else if (!favorite && existingIndex !== -1) {
            playlist.trackIds.splice(existingIndex, 1);
            playlist.updatedAt = Date.now();
        }
        return favorite;
    }

    private ensureFavoritesPlaylist(): Playlist {
        if (!Array.isArray(this.cache.playlists)) {
            this.cache.playlists = [];
        }

        const existing = this.cache.playlists.find((playlist) => playlist.id === FAVORITES_PLAYLIST_ID);
        if (existing) {
            existing.name = '收藏';
            existing.description = '';
            existing.systemType = 'favorites';
            existing.trackIds = Array.from(new Set(existing.trackIds));
            existing.manualTrackIds = Array.from(new Set(existing.manualTrackIds));
            delete existing.coverFileName;
            return existing;
        }

        const now = Date.now();
        const favorites: Playlist = {
            id: FAVORITES_PLAYLIST_ID,
            name: '收藏',
            description: '',
            trackIds: [],
            manualTrackIds: [],
            createdAt: now,
            updatedAt: now,
            systemType: 'favorites'
        };
        this.cache.playlists.push(favorites);
        return favorites;
    }

    private getFavoritesPlaylist(): Playlist {
        return this.ensureFavoritesPlaylist();
    }

    private getUserPlaylists(): Playlist[] {
        return Array.isArray(this.cache.playlists)
            ? this.cache.playlists.filter((playlist) => (
                playlist.id !== FAVORITES_PLAYLIST_ID
                && playlist.systemType !== 'favorites'
            ))
            : [];
    }

    private assertUserManagedPlaylist(playlistId: string): void {
        const playlist = this.getPlaylistById(playlistId);
        if (playlistId === FAVORITES_PLAYLIST_ID || playlist?.systemType === 'favorites') {
            throw new Error('系统收藏歌单不支持此操作');
        }
    }
}
