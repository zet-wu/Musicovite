import {nativeT} from '../services/i18n/Translation';
// 音乐库来源与歌单目录绑定控制器

import {BaseController, Controller, IpcHandle} from '../decorators/IpcHandler';
import {LibraryCacheManager, CachedTrack} from '../services/library/LibraryCacheManager';
import {LibrarySourceManager} from '../services/library/LibrarySourceManager';
import {WindowManager} from '../core/WindowManager';
import {LibraryDirectoryOverview, LibrarySyncHelper} from './library/LibrarySyncHelper';

@Controller('library-source')
export class LibrarySourceController extends BaseController {
    constructor(
        private libraryCacheManager: LibraryCacheManager,
        private librarySourceManager: LibrarySourceManager,
        private windowManager: WindowManager,
        private syncHelper: LibrarySyncHelper,
        private scanDirectorySource: (directoryPath: string, sourceId: string, publishUpdates?: boolean) => Promise<boolean>
    ) {
        super();
    }

    @IpcHandle('library:getLibrarySources')
    async getLibrarySources(): Promise<any[]> {
        await this.syncHelper.ensureLibrarySourcesLoaded();
        return this.librarySourceManager.getSources();
    }

    @IpcHandle('library:getLibraryDirectoryOverviews')
    async getLibraryDirectoryOverviews(): Promise<LibraryDirectoryOverview[]> {
        await this.syncHelper.ensureLibrarySourcesLoaded();
        const bindings = this.librarySourceManager.getPlaylistBindings();
        const playlistsById = new Map(
            this.libraryCacheManager.getAllPlaylists().map(playlist => [playlist.id, playlist])
        );

        return this.librarySourceManager.getSources()
            .filter(source => source.type === 'directory')
            .map(source => ({
                id: source.id,
                path: source.path,
                origin: source.origin,
                createdAt: source.createdAt,
                lastScanAt: source.lastScanAt,
                trackCount: this.syncHelper.getTracksForSource(source.id).length,
                bindings: bindings
                    .filter(binding => binding.sourceId === source.id)
                    .flatMap(binding => {
                        const playlist = playlistsById.get(binding.playlistId);
                        if (!playlist) return [];
                        const excludedPaths = new Set(binding.excludedPaths);
                        return [{
                            id: binding.id,
                            playlistId: binding.playlistId,
                            playlistName: playlist.name,
                            availableTrackCount: binding.managedFiles.filter(file => (
                                file.trackId && !excludedPaths.has(file.canonicalPath)
                            )).length,
                            excludedTrackCount: binding.excludedPaths.length,
                            createdAt: binding.createdAt,
                            lastSyncAt: binding.lastSyncAt
                        }];
                    })
            }));
    }

    @IpcHandle('library:getTracksByLibrarySource')
    async getTracksByLibrarySource(sourceId: string): Promise<CachedTrack[]> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const source = this.librarySourceManager.getSource(sourceId);
            if (!source) {
                console.warn(`⚠️ LibrarySourceController: 音乐库来源不存在: ${sourceId}`);
                return [];
            }
            return this.syncHelper.getTracksForSource(source.id);
        } catch (error: any) {
            console.error('❌ 获取音乐库来源歌曲失败:', error);
            return [];
        }
    }

    @IpcHandle('library:rescanLibrarySource')
    async rescanLibrarySource(sourceId: string): Promise<{success: boolean; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const source = this.librarySourceManager.getSource(sourceId);
            if (!source) throw new Error(nativeT('errors:librarySourceDoesNotExist'));
            if (source.type !== 'directory') throw new Error(nativeT('errors:onlyMusicFolderSourcesCanBeRescanned'));
            const success = await this.scanDirectorySource(source.path, source.id);
            this.syncHelper.emitSourcesUpdated();
            return {success, error: success ? undefined : nativeT('errors:couldNotRescanFolder')};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:registerLibraryDirectory')
    async registerLibraryDirectory(
        directoryPath: string
    ): Promise<{success: boolean; source?: any; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const {source} = await this.librarySourceManager.ensureSource(
                'directory',
                directoryPath,
                'settings'
            );
            this.syncHelper.emitSourcesUpdated();
            return {success: true, source};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:removeLibraryDirectory')
    async removeLibraryDirectory(
        directoryPath: string
    ): Promise<{success: boolean; removedTrackCount?: number; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const sourceId = this.librarySourceManager.createSourceId('directory', directoryPath);
            return await this.removeLibrarySource(sourceId);
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:getPlaylistBindings')
    async getPlaylistBindings(playlistId: string): Promise<any[]> {
        await this.syncHelper.ensureLibrarySourcesLoaded();
        return this.librarySourceManager.getPlaylistBindings()
            .filter(binding => binding.playlistId === playlistId)
            .map(binding => {
                const source = this.librarySourceManager.getSource(binding.sourceId);
                const excludedPaths = new Set(binding.excludedPaths);
                return {
                    ...binding,
                    source,
                    availableTrackCount: binding.managedFiles.filter(file => (
                        file.trackId && !excludedPaths.has(file.canonicalPath)
                    )).length,
                    excludedTrackCount: binding.excludedPaths.length
                };
            });
    }

    @IpcHandle('library:bindDirectoryToPlaylist')
    async bindDirectoryToPlaylist(
        playlistId: string,
        directoryPath: string
    ): Promise<{success: boolean; binding?: any; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const playlist = this.libraryCacheManager.getPlaylistById(playlistId);
            if (!playlist) throw new Error(nativeT('errors:playlistDoesNotExist'));
            if (playlist.systemType === 'favorites') throw new Error(nativeT('errors:foldersCannotBeBoundToFavorites'));

            const {source} = await this.librarySourceManager.ensureSource(
                'directory',
                directoryPath,
                'playlist_binding'
            );
            const {binding} = await this.librarySourceManager.createPlaylistBinding(playlistId, source.id);
            const scanned = await this.scanDirectorySource(directoryPath, source.id);
            this.syncHelper.emitSourcesUpdated();
            return {
                success: scanned,
                binding: this.librarySourceManager.getPlaylistBinding(binding.id),
                error: scanned ? undefined : nativeT('errors:folderBoundButTheInitialScanFailed')
            };
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:bindLibrarySourceToPlaylist')
    async bindLibrarySourceToPlaylist(
        playlistId: string,
        sourceId: string
    ): Promise<{success: boolean; binding?: any; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const playlist = this.libraryCacheManager.getPlaylistById(playlistId);
            if (!playlist) throw new Error(nativeT('errors:playlistDoesNotExist'));
            if (playlist.systemType === 'favorites') throw new Error(nativeT('errors:foldersCannotBeBoundToFavorites'));
            const source = this.librarySourceManager.getSource(sourceId);
            if (!source) throw new Error(nativeT('errors:librarySourceDoesNotExist'));
            if (source.type !== 'directory') throw new Error(nativeT('errors:onlyMusicFolderSourcesCanBeBound'));

            const {binding} = await this.librarySourceManager.createPlaylistBinding(playlistId, source.id);
            await this.librarySourceManager.synchronizeSourceBindings(source.id);
            const addedTrackIds = this.syncHelper.recomputePlaylistMembership(playlistId);
            await this.libraryCacheManager.saveCache();
            await this.syncHelper.maybeSetAutomaticPlaylistCover(playlistId, addedTrackIds);
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {
                success: true,
                binding: this.librarySourceManager.getPlaylistBinding(binding.id)
            };
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:rescanPlaylistBinding')
    async rescanPlaylistBinding(bindingId: string): Promise<{success: boolean; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const binding = this.librarySourceManager.getPlaylistBinding(bindingId);
            if (!binding) throw new Error(nativeT('errors:playlistFolderBindingDoesNotExist'));
            const source = this.librarySourceManager.getSource(binding.sourceId);
            if (!source) throw new Error(nativeT('errors:librarySourceDoesNotExist'));
            const success = await this.scanDirectorySource(source.path, source.id);
            this.syncHelper.emitSourcesUpdated();
            return {success, error: success ? undefined : nativeT('errors:couldNotRescanFolder')};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:restorePlaylistBindingExclusions')
    async restorePlaylistBindingExclusions(
        bindingId: string
    ): Promise<{success: boolean; restoredCount?: number; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const binding = this.librarySourceManager.getPlaylistBinding(bindingId);
            if (!binding) throw new Error(nativeT('errors:playlistFolderBindingDoesNotExist'));
            const restoredCount = await this.librarySourceManager.restorePlaylistBindingExclusions(bindingId);
            const addedTrackIds = this.syncHelper.recomputePlaylistMembership(binding.playlistId);
            await this.libraryCacheManager.saveCache();
            await this.syncHelper.maybeSetAutomaticPlaylistCover(binding.playlistId, addedTrackIds);
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {success: true, restoredCount};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:unbindDirectoryFromPlaylist')
    async unbindDirectoryFromPlaylist(
        bindingId: string,
        mode: 'keep' | 'remove'
    ): Promise<{success: boolean; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            if (mode !== 'keep' && mode !== 'remove') throw new Error(nativeT('errors:invalidUnbindMode'));
            const binding = this.librarySourceManager.getPlaylistBinding(bindingId);
            if (!binding) throw new Error(nativeT('errors:playlistFolderBindingDoesNotExist'));
            if (mode === 'keep') {
                this.libraryCacheManager.addManualTracksToPlaylist(
                    binding.playlistId,
                    this.syncHelper.getActiveBindingTrackIds(binding)
                );
            }
            await this.librarySourceManager.removePlaylistBinding(bindingId);
            this.syncHelper.recomputePlaylistMembership(binding.playlistId);
            await this.libraryCacheManager.saveCache();
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {success: true};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:removeLibrarySource')
    async removeLibrarySource(
        sourceId: string
    ): Promise<{success: boolean; removedTrackCount?: number; error?: string}> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const source = this.librarySourceManager.getSource(sourceId);
            if (!source) throw new Error(nativeT('errors:librarySourceDoesNotExist'));

            const uniqueTrackIds = source.knownFiles.flatMap(file => {
                if (this.librarySourceManager.isFileCoveredByOtherSource(file.path, sourceId)) return [];
                const trackId = this.libraryCacheManager.getTrackByPath(file.path)?.fileId || file.trackId;
                return trackId ? [trackId] : [];
            });
            const affectedPlaylistIds = this.librarySourceManager.getPlaylistBindings()
                .filter(binding => binding.sourceId === sourceId)
                .map(binding => binding.playlistId);

            await this.librarySourceManager.removeSource(sourceId);
            const removedTrackCount = this.libraryCacheManager.removeTracksFromIndex(uniqueTrackIds);
            for (const playlistId of Array.from(new Set(affectedPlaylistIds))) {
                this.syncHelper.recomputePlaylistMembership(playlistId);
            }
            await this.libraryCacheManager.saveCache();
            this.windowManager.sendToMainWindow('library:updated', this.libraryCacheManager.getTracks());
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {success: true, removedTrackCount};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }
}
