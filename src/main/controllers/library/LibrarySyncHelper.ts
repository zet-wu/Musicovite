import {
    FAVORITES_PLAYLIST_ID,
    LibraryCacheManager,
    CachedTrack,
    LibraryIndexClearSummary
} from '../../services/library/LibraryCacheManager';
import {EmbeddedCoverService} from '../../services/library/EmbeddedCoverService';
import {PlaylistCoverStorage} from '../../services/library/PlaylistCoverStorage';
import {
    LibrarySourceManager,
    partitionPlaylistBindings,
    type LibrarySourceKnownFile,
    type PlaylistSourceBinding
} from '../../services/library/LibrarySourceManager';
import {NetworkFileAdapter} from '../../services/network/NetworkFileAdapter';
import {WindowManager} from '../../core/WindowManager';
import type {TrackMetadata} from '../../types/global';

export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.wma', '.ape'];
export const BATCH_SIZE = 10;

export interface LibraryIndexRebuildResult extends LibraryIndexClearSummary {
    success: boolean;
    state: 'rebuilt' | 'no_sources' | 'partial' | 'failed';
    configuredSourceCount: number;
    scannedSourceCount: number;
    directorySourceCount: number;
    fileSourceCount: number;
    configuredFolderCount: number;
    scannedFolderCount: number;
    rebuiltTrackCount: number;
    failedSources: string[];
    failedFolders: string[];
    error?: string;
}

export interface LibraryImportResult {
    success: boolean;
    tracks: CachedTrack[];
    failedPaths: string[];
    coverUpdated?: boolean;
    coverPath?: string;
    error?: string;
}

export interface FolderPlaylistBindingSummary {
    id: string;
    playlistId: string;
    playlistName: string;
    availableTrackCount: number;
    excludedTrackCount: number;
    createdAt: number;
    lastSyncAt?: number;
}

export interface LibraryDirectoryOverview {
    id: string;
    path: string;
    origin: string;
    createdAt: number;
    lastScanAt?: number;
    trackCount: number;
    bindings: FolderPlaylistBindingSummary[];
}

export interface PlaylistCoverUpdateResult {
    coverUpdated: boolean;
    coverPath?: string;
}

export function extractExtendedTrackFields(metadata: TrackMetadata) {
    return {
        artists: metadata.artists,
        albumArtist: metadata.albumArtist,
        credits: metadata.credits,
        language: metadata.language,
        vocalTypeTag: metadata.vocalTypeTag,
        vocalType: metadata.vocalType,
        vocalTypeSource: metadata.vocalTypeSource,
    };
}

/**
 * 音乐库各子控制器共享的状态同步、封面自动提取与事件推送辅助类
 */
export class LibrarySyncHelper {
    constructor(
        private libraryCacheManager: LibraryCacheManager,
        private librarySourceManager: LibrarySourceManager,
        private windowManager: WindowManager,
        private embeddedCoverService: EmbeddedCoverService,
        private playlistCoverStorage: PlaylistCoverStorage,
        private networkFileAdapter: NetworkFileAdapter,
        private loadAutoPlaylistCoverSetting: () => Promise<boolean>
    ) {
    }

    async maybeSetAutomaticPlaylistCover(
        playlistId: string,
        addedTrackIds: string[]
    ): Promise<PlaylistCoverUpdateResult> {
        if (addedTrackIds.length === 0 || playlistId === FAVORITES_PLAYLIST_ID) {
            return {coverUpdated: false};
        }
        if (this.libraryCacheManager.getPlaylistCoverFileName(playlistId)) {
            return {coverUpdated: false};
        }
        if (!await this.loadAutoPlaylistCoverSetting()) {
            return {coverUpdated: false};
        }

        for (const trackId of addedTrackIds) {
            const track = this.libraryCacheManager.getTrackByFileId(trackId);
            if (!track) continue;
            let snapshotFileName: string | null = null;
            try {
                const cover = await this.embeddedCoverService.getCover(track.filePath, this.networkFileAdapter);
                if (!cover) continue;
                const snapshot = await this.playlistCoverStorage.saveSnapshot(playlistId, cover.data);
                snapshotFileName = snapshot.fileName;
                this.libraryCacheManager.updatePlaylistCover(playlistId, snapshot.fileName);
                await this.libraryCacheManager.saveCache();
                console.log(`✅ 已从歌曲内嵌图片生成歌单封面: ${track.title || track.fileName}`);
                return {coverUpdated: true, coverPath: snapshot.filePath};
            } catch (error) {
                if (snapshotFileName) {
                    this.libraryCacheManager.removePlaylistCover(playlistId);
                    await this.playlistCoverStorage.remove(snapshotFileName).catch(() => undefined);
                }
                console.warn(`⚠️ 自动提取歌单封面失败: ${track.title || track.fileName}`, error);
            }
        }
        return {coverUpdated: false};
    }

    emitFavoritesChanged(trackIds: string[], favorite?: boolean): void {
        if (trackIds.length === 0) return;
        const win = this.windowManager.getMainWindow();
        win?.webContents.send('library:favoritesChanged', {trackIds, favorite});
    }

    async ensureLibrarySourcesLoaded(): Promise<void> {
        await this.librarySourceManager.load();
        const removedOrphanBindings = await this.librarySourceManager.removeOrphanedPlaylistBindings(
            this.libraryCacheManager.getAllPlaylists().map(playlist => playlist.id)
        );
        if (removedOrphanBindings.length > 0) {
            const orphanPlaylistCount = new Set(
                removedOrphanBindings.map(binding => binding.playlistId)
            ).size;
            console.warn(
                `🧹 已清理 ${removedOrphanBindings.length} 条孤儿歌单绑定，涉及 ${orphanPlaylistCount} 个已丢失歌单`
            );
        }
    }

    createKnownFiles(filePaths: string[]): LibrarySourceKnownFile[] {
        return filePaths.map(filePath => ({
            path: filePath,
            canonicalPath: this.librarySourceManager.canonicalize(filePath),
            trackId: this.libraryCacheManager.getTrackByPath(filePath)?.fileId
        }));
    }

    getTracksForSource(sourceId: string): CachedTrack[] {
        const source = this.librarySourceManager.getSources().find(item => item.id === sourceId);
        if (!source) return [];
        const trackIds = new Set(source.knownFiles.flatMap(file => file.trackId ? [file.trackId] : []));
        return this.libraryCacheManager.getTracks().filter(track => trackIds.has(track.fileId));
    }

    async synchronizeBindingsForSource(sourceId: string, publishUpdates = true): Promise<void> {
        const bindings = await this.librarySourceManager.synchronizeSourceBindings(sourceId);
        const {activeBindings, orphanBindings} = partitionPlaylistBindings(
            bindings,
            this.libraryCacheManager.getAllPlaylists().map(playlist => playlist.id)
        );
        if (orphanBindings.length > 0) {
            console.warn(
                `⚠️ 跳过 ${orphanBindings.length} 条孤儿歌单绑定，来源: ${sourceId}`
            );
        }
        const playlistIds = Array.from(new Set(activeBindings.map(binding => binding.playlistId)));
        const additions = playlistIds.map(playlistId => ({
            playlistId,
            trackIds: this.recomputePlaylistMembership(playlistId)
        }));
        if (playlistIds.length > 0) {
            await this.libraryCacheManager.saveCache();
            for (const addition of additions) {
                await this.maybeSetAutomaticPlaylistCover(addition.playlistId, addition.trackIds);
            }
            if (publishUpdates) this.emitPlaylistsUpdated();
        }
    }

    recomputePlaylistMembership(playlistId: string): string[] {
        const existingPlaylist = this.libraryCacheManager.getPlaylistById(playlistId);
        if (!existingPlaylist) {
            console.warn(`⚠️ 跳过不存在歌单的成员同步: ${playlistId}`);
            return [];
        }
        const previousTrackIds = new Set(existingPlaylist.trackIds);
        const bindings = this.librarySourceManager.getPlaylistBindings()
            .filter(binding => binding.playlistId === playlistId);
        const bindingTrackIds = bindings.flatMap(binding => this.getActiveBindingTrackIds(binding));
        const playlist = this.libraryCacheManager.setPlaylistMaterializedTracks(playlistId, bindingTrackIds);
        return playlist.trackIds.filter(trackId => !previousTrackIds.has(trackId));
    }

    getActiveBindingTrackIds(binding: PlaylistSourceBinding): string[] {
        const excludedPaths = new Set(binding.excludedPaths);
        return binding.managedFiles.flatMap(file => (
            file.trackId && !excludedPaths.has(file.canonicalPath) ? [file.trackId] : []
        ));
    }

    emitPlaylistsUpdated(): void {
        this.windowManager.sendToMainWindow(
            'library:playlistsUpdated',
            this.libraryCacheManager.getAllPlaylists()
        );
    }

    emitSourcesUpdated(): void {
        this.windowManager.sendToMainWindow(
            'library:sourcesUpdated',
            this.librarySourceManager.getSources()
        );
    }
}
