import {nativeT} from '../services/i18n/Translation';
// 音乐库索引、缓存与扫描控制器

import * as fs from 'fs';
import * as path from 'path';
import {BaseController, Controller, IpcHandle} from '../decorators/IpcHandler';
import {
    CURRENT_METADATA_VERSION,
    LibraryCacheManager,
    CachedTrack,
    GetTracksOptions,
    LibraryIndexClearSummary,
    LibrarySearchField
} from '../services/library/LibraryCacheManager';
import {LibrarySourceManager} from '../services/library/LibrarySourceManager';
import {NetworkFileAdapter} from '../services/network/NetworkFileAdapter';
import {NetworkDriveManager} from '../services/network/NetworkDriveManager';
import {WindowManager} from '../core/WindowManager';
import type {TrackMetadata} from '../types/global';
import {
    AUDIO_EXTENSIONS,
    BATCH_SIZE,
    LibrarySyncHelper,
    PlaylistCoverUpdateResult,
    extractExtendedTrackFields,
    type FolderPlaylistBindingSummary,
    type LibraryDirectoryOverview,
    type LibraryImportResult,
    type LibraryIndexRebuildResult
} from './library/LibrarySyncHelper';

export type {
    FolderPlaylistBindingSummary,
    LibraryDirectoryOverview,
    LibraryImportResult,
    LibraryIndexRebuildResult
};

@Controller('library')
export class LibraryController extends BaseController {
    // shared audio engine state (reference shared with AudioController)
    readonly audioEngineState: any;

    constructor(
        private libraryCacheManager: LibraryCacheManager,
        private networkDriveManager: NetworkDriveManager,
        private networkFileAdapter: NetworkFileAdapter,
        private windowManager: WindowManager,
        private parseMetadata: (filePath: string, adapter?: any, opts?: any) => Promise<TrackMetadata>,
        private librarySourceManager: LibrarySourceManager,
        private syncHelper: LibrarySyncHelper,
        audioEngineState: any
    ) {
        super();
        this.audioEngineState = audioEngineState;
    }

    // ── 缓存与查询 ──────────────────────────────────────────────

    @IpcHandle('library:loadCachedTracks')
    async loadCachedTracks(): Promise<CachedTrack[]> {
        return this.libraryCacheManager.getTracks();
    }

    @IpcHandle('library:validateCache')
    async validateCache(): Promise<any> {
        try {
            const mountedDrives = Array.from(this.networkDriveManager.getMountedDrives().keys());
            const result = await this.libraryCacheManager.validateCachedTracks((progress: any) => {
                this.windowManager.sendToMainWindow('library:cacheValidationProgress', progress);
            });

            const hasInvalid = result.invalid.length > 0;
            if (hasInvalid) {
                this.libraryCacheManager.removeInvalidTracks(result.invalid);
            }

            // 自动静默补扫：覆盖已修改文件（如 Picard / Vocalcite 更新）以及旧版缓存条目
            const modifiedItems = Array.isArray(result.modified) ? result.modified : [];
            const outdatedItems = Array.isArray(result.outdatedMetadata) ? result.outdatedMetadata : [];
            const refreshTargets: Array<{ track: CachedTrack; stats?: any }> = [
                ...modifiedItems.map(item => ({track: item.track, stats: item.stats})),
                ...outdatedItems.map(track => ({track, stats: undefined}))
            ];

            let refreshedCount = 0;
            if (refreshTargets.length > 0) {
                console.log(`🔄 后台静默补扫元数据: ${refreshTargets.length} 首（已修改: ${modifiedItems.length}, 待升级: ${outdatedItems.length}）`);
                for (let i = 0; i < refreshTargets.length; i += BATCH_SIZE) {
                    const batch = refreshTargets.slice(i, i + BATCH_SIZE);
                    await Promise.all(batch.map(async ({track, stats}) => {
                        try {
                            const isNetwork = this.networkFileAdapter.isNetworkPath(track.filePath);
                            const metadata = await this.parseMetadata(
                                track.filePath,
                                isNetwork ? this.networkFileAdapter : undefined,
                                {skipCover: true, skipLyrics: true}
                            );
                            const updated = this.libraryCacheManager.updateTrackInCache(
                                track.filePath,
                                {
                                    title: metadata.title,
                                    artist: metadata.artist,
                                    album: metadata.album,
                                    duration: metadata.duration || track.duration,
                                    bitrate: metadata.bitrate ?? track.bitrate,
                                    sampleRate: metadata.sampleRate ?? track.sampleRate,
                                    year: metadata.year,
                                    genre: Array.isArray(metadata.genre)
                                        ? metadata.genre.join(', ')
                                        : metadata.genre,
                                    track: (metadata as any).track,
                                    disc: (metadata as any).disc,
                                    metadataVersion: CURRENT_METADATA_VERSION,
                                    ...extractExtendedTrackFields(metadata)
                                },
                                stats
                            );
                            if (updated) refreshedCount++;
                        } catch (error: any) {
                            console.warn(`⚠️ 静默补扫失败 ${track.filePath}:`, error?.message || error);
                        }
                    }));
                }
            }

            const cacheChanged = hasInvalid || refreshedCount > 0;
            let updatedTracks: CachedTrack[] | undefined;
            if (cacheChanged) {
                await this.libraryCacheManager.saveCache();
                this.syncHelper.emitPlaylistsUpdated();
                if (typeof this.libraryCacheManager.getTracks === 'function') {
                    updatedTracks = this.libraryCacheManager.getTracks();
                    this.windowManager.sendToMainWindow('library:updated', updatedTracks);
                }
            }

            console.log(`✅ 缓存验证完成 - 有效: ${result.valid.length}, 无效: ${result.invalid.length}, 已修改: ${result.modified.length}, 已补扫: ${refreshedCount}`);
            return {
                valid: result.valid.length,
                invalid: result.invalid.length,
                modified: result.modified.length,
                refreshed: refreshedCount,
                tracks: updatedTracks,
                mountedDrives,
            };
        } catch (error: any) {
            console.error('❌ 验证缓存失败:', error);
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:removeTrack')
    async removeTrack(trackFileId: string): Promise<{ success: boolean; error?: string }> {
        try {
            const track = this.libraryCacheManager.removeTrack(trackFileId);
            await this.libraryCacheManager.saveCache();
            this.syncHelper.emitPlaylistsUpdated();
            console.log(`🗑️ 从音乐库删除: ${track.title}`);
            return {success: true};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:removeTracksByDrive')
    async removeTracksByDrive(driveId: string): Promise<{ success: boolean; removedCount?: number; error?: string }> {
        try {
            const removedCount = this.libraryCacheManager.removeTracksByDrive(driveId);
            await this.libraryCacheManager.saveCache();
            if (removedCount > 0) this.syncHelper.emitPlaylistsUpdated();
            return {success: true, removedCount};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:clearIgnoreList')
    async clearIgnoreList(): Promise<{ success: boolean; error?: string }> {
        try {
            this.libraryCacheManager.clearIgnoreList();
            await this.libraryCacheManager.saveCache();
            return {success: true};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:getTracks')
    async getTracks(options: GetTracksOptions = {}): Promise<any[]> {
        return this.libraryCacheManager.getTracks(options);
    }

    @IpcHandle('library:search')
    async search(query: string, fields?: LibrarySearchField[]): Promise<any[]> {
        try {
            return this.libraryCacheManager.searchTracks(query, fields);
        } catch (error) {
            console.error('❌ 搜索失败:', error);
            return [];
        }
    }

    @IpcHandle('library:getCacheStatistics')
    async getCacheStatistics(): Promise<any> {
        return this.libraryCacheManager.getCacheStatistics();
    }

    @IpcHandle('library:getTracksByDrive')
    async getTracksByDrive(driveId: string): Promise<any[]> {
        try {
            const tracks = this.libraryCacheManager.getTracksByDrive(driveId);
            console.log(`📀 获取网络磁盘 ${driveId} 的歌曲: ${tracks.length} 首`);
            return tracks;
        } catch (error: any) {
            console.error('❌ 获取网络磁盘歌曲失败:', error);
            return [];
        }
    }

    // ── 扫描与导入 ──────────────────────────────────────────────

    async scanDirectories(directoryPaths: string[]): Promise<{scannedFolderCount: number; failedFolders: string[]}> {
        const failedFolders: string[] = [];
        let scannedFolderCount = 0;

        for (const directoryPath of directoryPaths) {
            const result = await this.importLibraryDirectory(directoryPath);
            if (result.success) {
                scannedFolderCount++;
            } else {
                failedFolders.push(directoryPath);
            }
        }

        return {scannedFolderCount, failedFolders};
    }

    @IpcHandle('library:scanDirectory')
    async scanDirectory(directoryPath: string): Promise<boolean> {
        return (await this.importLibraryDirectory(directoryPath)).success;
    }

    @IpcHandle('library:importLibraryDirectory')
    async importLibraryDirectory(directoryPath: string): Promise<LibraryImportResult> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const {source} = await this.librarySourceManager.ensureSource('directory', directoryPath, 'scan');
            const success = await this.scanDirectorySource(directoryPath, source.id);
            this.syncHelper.emitSourcesUpdated();
            return {
                success,
                tracks: success ? this.syncHelper.getTracksForSource(source.id) : [],
                failedPaths: success ? [] : [directoryPath],
                error: success ? undefined : nativeT('errors:folderScanFailed')
            };
        } catch (error: any) {
            console.error('❌ 导入音乐文件夹失败:', error);
            return {success: false, tracks: [], failedPaths: [directoryPath], error: error.message};
        }
    }

    async scanDirectorySource(
        directoryPath: string,
        sourceId: string,
        publishUpdates = true
    ): Promise<boolean> {
        try {
            const scanStartTime = Date.now();
            const isNetwork = this.networkFileAdapter.isNetworkPath(directoryPath);

            if (isNetwork) {
                return this.scanNetworkDirectory(directoryPath, scanStartTime, sourceId, publishUpdates);
            }

            const tracks: any[] = [];
            const tracksToCache: any[] = [];
            const fsPromises = fs.promises;
            const rootStat = await fsPromises.stat(directoryPath);
            if (!rootStat.isDirectory()) {
                throw new Error(nativeT('errors:scanPathIsNotAFolder'));
            }

            const collectFiles = async (dir: string): Promise<{ path: string; stat: fs.Stats; name: string }[]> => {
                const files: any[] = [];
                try {
                    const items = await fsPromises.readdir(dir);
                    const itemPaths = items.map(i => path.join(dir, i));
                    const stats = await Promise.all(itemPaths.map(p => fsPromises.stat(p).catch(() => null)));
                    for (let i = 0; i < items.length; i++) {
                        const stat = stats[i];
                        if (!stat) continue;
                        if (stat.isDirectory()) files.push(...await collectFiles(itemPaths[i]));
                        else if (AUDIO_EXTENSIONS.includes(path.extname(items[i]).toLowerCase())) {
                            files.push({path: itemPaths[i], stat, name: items[i]});
                        }
                    }
                } catch (e: any) {
                    console.error(`扫描目录错误 ${dir}:`, e.message);
                }
                return files;
            };

            const files = await collectFiles(directoryPath);

            for (let i = 0; i < files.length; i += BATCH_SIZE) {
                const batch = files.slice(i, i + BATCH_SIZE);
                const results = await Promise.all(batch.map(async ({path: fp, stat, name}) => {
                    try {
                        const metadata = await this.parseMetadata(fp, null, {skipCover: true, skipLyrics: true});
                        return {
                            trackData: {
                                filePath: fp, fileName: name,
                                title: metadata.title, artist: metadata.artist, album: metadata.album,
                                duration: metadata.duration, bitrate: metadata.bitrate, sampleRate: metadata.sampleRate,
                                year: metadata.year, genre: metadata.genre,
                                track: (metadata as any).track, disc: (metadata as any).disc,
                                ...extractExtendedTrackFields(metadata),
                                fileSize: stat.size, embeddedLyrics: metadata.embeddedLyrics
                            },
                            filePath: fp,
                            stats: stat
                        };
                    } catch (e: any) {
                        console.warn(`解析失败 ${fp}:`, e.message);
                        return null;
                    }
                }));

                for (const r of results) {
                    if (r) {
                        tracks.push(r.trackData);
                        tracksToCache.push(r);
                    }
                }

                const win = this.windowManager.getMainWindow();
                if (win && tracks.length > 0) {
                    win.webContents.send('library:scanProgress', {
                        current: i + batch.length,
                        total: files.length,
                        tracks: tracks.length
                    });
                }
            }

            if (tracksToCache.length > 0) {
                this.libraryCacheManager.addTracks(tracksToCache);
            }
            this.libraryCacheManager.addScannedDirectory(directoryPath);
            const scanDuration = Date.now() - scanStartTime;
            this.libraryCacheManager.updateScanStatistics(scanStartTime, scanDuration);
            await this.libraryCacheManager.saveCache();
            await this.librarySourceManager.updateSourceScan(
                sourceId,
                this.syncHelper.createKnownFiles(files.map(file => file.path)),
                true
            );
            await this.syncHelper.synchronizeBindingsForSource(sourceId, publishUpdates);

            if (publishUpdates) {
                const allTracks = this.libraryCacheManager.getTracks();
                const win = this.windowManager.getMainWindow();
                if (win) win.webContents.send('library:updated', allTracks);
            }
            return true;
        } catch (error: any) {
            console.error('❌ 扫描目录失败:', error);
            return false;
        }
    }

    private async scanNetworkDirectory(
        networkPath: string,
        scanStartTime: number,
        sourceId: string,
        publishUpdates: boolean
    ): Promise<boolean> {
        const tracks: any[] = [];
        const tracksToCache: any[] = [];
        const rootStat = await this.networkFileAdapter.stat(networkPath);
        if (typeof rootStat.isDirectory === 'function' && !rootStat.isDirectory()) {
            throw new Error(nativeT('errors:networkScanPathIsNotAFolder'));
        }

        const collectNetworkFiles = async (dirPath: string): Promise<{ path: string; stat: any; name: string }[]> => {
            const files: any[] = [];
            try {
                const items = await this.networkFileAdapter.readdir(dirPath);
                const itemPaths = items.map(item => this.networkFileAdapter.joinNetworkPath(dirPath, item));
                const stats = await Promise.all(
                    itemPaths.map(p => this.networkFileAdapter.stat(p).catch(() => null))
                );
                for (let i = 0; i < items.length; i++) {
                    const stat = stats[i];
                    if (!stat) continue;
                    const isDir = typeof stat.isDirectory === 'function' ? stat.isDirectory() : false;
                    if (isDir) files.push(...await collectNetworkFiles(itemPaths[i]));
                    else if (AUDIO_EXTENSIONS.includes(path.extname(items[i]).toLowerCase())) {
                        files.push({path: itemPaths[i], stat, name: items[i]});
                    }
                }
            } catch (e: any) {
                console.error(`扫描网络目录错误 ${dirPath}:`, e.message);
            }
            return files;
        };

        const files = await collectNetworkFiles(networkPath);

        for (let i = 0; i < files.length; i += BATCH_SIZE) {
            const batch = files.slice(i, i + BATCH_SIZE);
            const results = await Promise.all(batch.map(async ({path: fp, stat, name}) => {
                try {
                    const metadata = await this.parseMetadata(fp, this.networkFileAdapter, {
                        skipCover: true,
                        skipLyrics: true
                    });
                    return {
                        trackData: {
                            filePath: fp, fileName: name,
                            title: metadata.title, artist: metadata.artist, album: metadata.album,
                            duration: metadata.duration, bitrate: metadata.bitrate, sampleRate: metadata.sampleRate,
                            year: metadata.year, genre: metadata.genre,
                            track: (metadata as any).track, disc: (metadata as any).disc,
                            ...extractExtendedTrackFields(metadata),
                            fileSize: stat.size, embeddedLyrics: metadata.embeddedLyrics, isNetworkFile: true
                        },
                        filePath: fp,
                        stats: stat
                    };
                } catch (e: any) {
                    console.warn(`处理网络文件失败 ${fp}:`, e.message);
                    return null;
                }
            }));

            for (const r of results) {
                if (r) {
                    tracks.push(r.trackData);
                    tracksToCache.push(r);
                }
            }

            const win = this.windowManager.getMainWindow();
            if (win) win.webContents.send('library:scanProgress', {
                current: i + batch.length,
                total: files.length,
                tracks: tracks.length
            });
        }

        if (tracksToCache.length > 0) {
            this.libraryCacheManager.addTracks(tracksToCache);
        }
        this.libraryCacheManager.addScannedDirectory(networkPath);
        const scanDuration = Date.now() - scanStartTime;
        this.libraryCacheManager.updateScanStatistics(scanStartTime, scanDuration);
        await this.libraryCacheManager.saveCache();
        await this.librarySourceManager.updateSourceScan(
            sourceId,
            this.syncHelper.createKnownFiles(files.map(file => file.path)),
            true
        );
        await this.syncHelper.synchronizeBindingsForSource(sourceId, publishUpdates);

        console.log(`✅ 网络扫描完成，找到 ${tracks.length} 个音频文件`);
        if (publishUpdates) {
            const allTracks = this.libraryCacheManager.getTracks();
            const win = this.windowManager.getMainWindow();
            if (win) win.webContents.send('library:updated', allTracks);
        }
        return true;
    }

    @IpcHandle('library:rebuildLibraryIndex')
    async rebuildLibraryIndex(): Promise<LibraryIndexRebuildResult> {
        let summary: LibraryIndexClearSummary = {
            clearedTrackCount: 0,
            preservedPlaylistCount: 0,
            preservedPlaylistReferenceCount: 0,
            preservedIgnoredFileCount: 0
        };

        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const sources = this.librarySourceManager.getSources();
            summary = await this.libraryCacheManager.clearLibraryIndex();
            this.windowManager.sendToMainWindow('library:updated', []);
            this.syncHelper.emitPlaylistsUpdated();
            console.log(`✅ 音乐库索引已清除，共移除 ${summary.clearedTrackCount} 首歌曲`);

            if (sources.length === 0) {
                return {
                    success: true,
                    state: 'no_sources',
                    configuredSourceCount: 0,
                    scannedSourceCount: 0,
                    directorySourceCount: 0,
                    fileSourceCount: 0,
                    configuredFolderCount: 0,
                    scannedFolderCount: 0,
                    rebuiltTrackCount: 0,
                    failedSources: [],
                    failedFolders: [],
                    ...summary
                };
            }

            const scanResult = await this.scanAllLibrarySources();
            const rebuiltTrackCount = this.libraryCacheManager.getAllTracks().length;
            const state = scanResult.failedSources.length === 0
                ? 'rebuilt'
                : scanResult.scannedSourceCount > 0 ? 'partial' : 'failed';

            return {
                success: state !== 'failed',
                state,
                configuredFolderCount: scanResult.directorySourceCount,
                rebuiltTrackCount,
                ...scanResult,
                ...summary,
                error: state === 'failed' ? nativeT('errors:allLibrarySourceScansFailed') : undefined
            };
        } catch (error: any) {
            console.error('❌ 重建音乐库索引失败:', error);
            return {
                success: false,
                state: 'failed',
                configuredSourceCount: 0,
                scannedSourceCount: 0,
                directorySourceCount: 0,
                fileSourceCount: 0,
                configuredFolderCount: 0,
                scannedFolderCount: 0,
                rebuiltTrackCount: this.libraryCacheManager.getAllTracks().length,
                failedSources: [],
                failedFolders: [],
                ...summary,
                error: error.message
            };
        }
    }

    async scanAllLibrarySources(): Promise<{
        configuredSourceCount: number;
        scannedSourceCount: number;
        directorySourceCount: number;
        fileSourceCount: number;
        scannedFolderCount: number;
        failedSources: string[];
        failedFolders: string[];
    }> {
        await this.syncHelper.ensureLibrarySourcesLoaded();
        const sources = this.librarySourceManager.getSources();
        const failedSources: string[] = [];
        const failedFolders: string[] = [];
        let scannedSourceCount = 0;
        let scannedFolderCount = 0;

        for (const source of sources) {
            try {
                if (source.type === 'directory') {
                    const success = await this.scanDirectorySource(source.path, source.id, false);
                    if (!success) throw new Error(nativeT('errors:folderScanFailed'));
                    scannedFolderCount++;
                } else {
                    await this.importLibraryFile(source.path, false);
                }
                scannedSourceCount++;
            } catch (error: any) {
                failedSources.push(source.path);
                if (source.type === 'directory') failedFolders.push(source.path);
                console.warn(`⚠️ 扫描音乐库来源失败 ${source.path}:`, error.message);
            }
        }

        this.windowManager.sendToMainWindow('library:updated', this.libraryCacheManager.getTracks());
        this.syncHelper.emitPlaylistsUpdated();
        this.syncHelper.emitSourcesUpdated();
        return {
            configuredSourceCount: sources.length,
            scannedSourceCount,
            directorySourceCount: sources.filter(source => source.type === 'directory').length,
            fileSourceCount: sources.filter(source => source.type === 'file').length,
            scannedFolderCount,
            failedSources,
            failedFolders
        };
    }

    @IpcHandle('library:importLibraryFiles')
    async importLibraryFiles(
        filePaths: string[],
        targetPlaylistId?: string
    ): Promise<LibraryImportResult> {
        const tracks: CachedTrack[] = [];
        const failedPaths: string[] = [];

        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            if (targetPlaylistId) {
                const playlist = this.libraryCacheManager.getPlaylistById(targetPlaylistId);
                if (!playlist) throw new Error(nativeT('errors:playlistDoesNotExist'));
                if (playlist.systemType === 'favorites') throw new Error(nativeT('errors:filesCannotBeImportedIntoFavorites'));
            }
            for (const filePath of Array.from(new Set(filePaths || []))) {
                try {
                    const track = await this.importLibraryFile(filePath, true);
                    if (track) tracks.push(track);
                } catch (error: any) {
                    failedPaths.push(filePath);
                    console.warn(`⚠️ 导入音乐文件失败 ${filePath}:`, error.message);
                }
            }

            let coverResult: PlaylistCoverUpdateResult = {coverUpdated: false};
            if (targetPlaylistId && tracks.length > 0) {
                const addedTrackIds: string[] = [];
                for (const track of tracks) {
                    try {
                        this.libraryCacheManager.addTrackToPlaylist(targetPlaylistId, track.fileId);
                        addedTrackIds.push(track.fileId);
                    } catch (error: any) {
                        if (error.code !== 'PLAYLIST_TRACK_ALREADY_EXISTS') throw error;
                    }
                }
                await this.libraryCacheManager.saveCache();
                coverResult = await this.syncHelper.maybeSetAutomaticPlaylistCover(targetPlaylistId, addedTrackIds);
                this.syncHelper.emitPlaylistsUpdated();
            }
            this.windowManager.sendToMainWindow('library:updated', this.libraryCacheManager.getTracks());
            this.syncHelper.emitSourcesUpdated();
            return {
                success: failedPaths.length === 0,
                tracks,
                failedPaths,
                ...coverResult,
                error: failedPaths.length > 0 ? `${failedPaths.length} 个文件导入失败` : undefined
            };
        } catch (error: any) {
            console.error('❌ 导入音乐文件失败:', error);
            return {success: false, tracks, failedPaths: filePaths || [], error: error.message};
        }
    }

    private async importLibraryFile(
        filePath: string,
        restoreIgnored: boolean
    ): Promise<CachedTrack | null> {
        const extension = path.extname(filePath).toLowerCase();
        if (!AUDIO_EXTENSIONS.includes(extension)) throw new Error(nativeT('errors:unsupportedAudioFormat'));

        const isNetwork = this.networkFileAdapter.isNetworkPath(filePath);
        const stats = isNetwork
            ? await this.networkFileAdapter.stat(filePath)
            : await fs.promises.stat(filePath);
        const isDirectory = typeof stats.isDirectory === 'function'
            ? stats.isDirectory()
            : Boolean((stats as any).isDirectory);
        if (isDirectory) throw new Error(nativeT('errors:selectedPathIsAFolder'));

        const {source} = await this.librarySourceManager.ensureSource('file', filePath, 'file_import');
        const restoredFromIgnoreList = restoreIgnored
            ? this.libraryCacheManager.removeFromIgnoreList(filePath)
            : false;
        if (!restoreIgnored && this.libraryCacheManager.isFileIgnored(filePath)) {
            await this.librarySourceManager.updateSourceScan(
                source.id,
                this.syncHelper.createKnownFiles([filePath]),
                true
            );
            return null;
        }

        const existing = this.libraryCacheManager.getTrackByPath(filePath);
        if (existing) {
            if (restoredFromIgnoreList) await this.libraryCacheManager.saveCache();
            await this.librarySourceManager.updateSourceScan(
                source.id,
                this.syncHelper.createKnownFiles([filePath]),
                true
            );
            return existing;
        }

        const metadata = await this.parseMetadata(
            filePath,
            isNetwork ? this.networkFileAdapter : undefined,
            {skipCover: true, skipLyrics: true}
        );
        const fileName = path.basename(filePath);
        const track = this.libraryCacheManager.addTrack({
            filePath,
            fileName,
            title: metadata.title || path.basename(fileName, extension),
            artist: metadata.artist || '',
            album: metadata.album || '',
            duration: metadata.duration || 0,
            bitrate: metadata.bitrate,
            sampleRate: metadata.sampleRate,
            year: metadata.year,
            genre: Array.isArray(metadata.genre) ? metadata.genre.join(', ') : (metadata.genre || ''),
            track: (metadata as any).track,
            disc: (metadata as any).disc,
            ...extractExtendedTrackFields(metadata),
            embeddedLyrics: metadata.embeddedLyrics,
            fileSize: stats.size || 0,
            isNetworkFile: isNetwork
        }, filePath, stats as fs.Stats);
        if (!track) throw new Error(nativeT('errors:couldNotAddTrack'));

        await this.libraryCacheManager.saveCache();
        await this.librarySourceManager.updateSourceScan(
            source.id,
            this.syncHelper.createKnownFiles([filePath]),
            true
        );
        return track;
    }

    @IpcHandle('library:scanSingleFile')
    async scanSingleFile(networkPath: string): Promise<any> {
        const existed = Boolean(this.libraryCacheManager.getTrackByPath(networkPath));
        const result = await this.importLibraryFiles([networkPath]);
        return {
            success: result.success,
            track: result.tracks[0],
            isNew: result.success ? !existed : undefined,
            error: result.error
        };
    }

    @IpcHandle('library:scanNetworkDrive')
    async scanNetworkDrive(driveId: string, relativePath = '/'): Promise<boolean> {
        try {
            const driveInfo = this.networkDriveManager.getDriveInfo(driveId);
            if (!driveInfo) throw new Error(`网络磁盘 ${driveId} 未找到`);
            const status = this.networkDriveManager.getDriveStatus(driveId);
            if (!status || !status.connected) throw new Error(`网络磁盘 ${driveId} 未连接`);
            const networkPath = this.networkFileAdapter.buildNetworkPath(driveId, relativePath);
            console.log(`🌐 扫描网络磁盘: ${driveInfo.config.displayName} - ${networkPath}`);
            return (await this.importLibraryDirectory(networkPath)).success;
        } catch (error: any) {
            console.error('❌ 网络磁盘扫描失败:', error);
            return false;
        }
    }

    @IpcHandle('library:addTrackToLibrary')
    async addTrackToLibrary(audioFile: any): Promise<{
        success: boolean;
        track?: any;
        isNew?: boolean;
        error?: string
    }> {
        const filePath = audioFile?.filePath;
        if (!filePath) return {success: false, error: nativeT('errors:audioFilePathIsMissing')};
        const existed = Boolean(this.libraryCacheManager.getTrackByPath(filePath));
        const result = await this.importLibraryFiles([filePath]);
        return {
            success: result.success,
            track: result.tracks[0],
            isNew: result.success ? !existed : undefined,
            error: result.error
        };
    }
}
