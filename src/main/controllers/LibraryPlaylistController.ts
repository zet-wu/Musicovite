import {nativeT} from '../services/i18n/Translation';
// 音乐库歌单与歌单封面控制器

import {BaseController, Controller, IpcHandle} from '../decorators/IpcHandler';
import {FAVORITES_PLAYLIST_ID, LibraryCacheManager} from '../services/library/LibraryCacheManager';
import {EmbeddedCoverService} from '../services/library/EmbeddedCoverService';
import {PlaylistCoverStorage} from '../services/library/PlaylistCoverStorage';
import {LibrarySourceManager} from '../services/library/LibrarySourceManager';
import {NetworkFileAdapter} from '../services/network/NetworkFileAdapter';
import {LibrarySyncHelper} from './library/LibrarySyncHelper';

@Controller('library-playlist')
export class LibraryPlaylistController extends BaseController {
    constructor(
        private libraryCacheManager: LibraryCacheManager,
        private librarySourceManager: LibrarySourceManager,
        private embeddedCoverService: EmbeddedCoverService,
        private playlistCoverStorage: PlaylistCoverStorage,
        private networkFileAdapter: NetworkFileAdapter,
        private syncHelper: LibrarySyncHelper
    ) {
        super();
    }

    @IpcHandle('library:createPlaylist')
    async createPlaylist(name: string, description = ''): Promise<{
        success: boolean;
        playlist?: any;
        error?: string
    }> {
        try {
            const playlist = this.libraryCacheManager.createPlaylist(name, description);
            await this.libraryCacheManager.saveCache();
            this.syncHelper.emitPlaylistsUpdated();
            return {success: true, playlist};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:getPlaylists')
    async getPlaylists(): Promise<any[]> {
        try {
            return this.libraryCacheManager.getAllPlaylists();
        } catch (error) {
            console.error('❌ 获取歌单列表失败:', error);
            return [];
        }
    }

    @IpcHandle('library:getPlaylistDetail')
    async getPlaylistDetail(playlistId: string): Promise<any> {
        try {
            const playlist = this.libraryCacheManager.getPlaylistById(playlistId);
            if (!playlist) return {success: false, error: nativeT('errors:playlistDoesNotExist')};
            const allTracks = this.libraryCacheManager.getTracks();
            const tracks = playlist.trackIds
                .map((id: string) => allTracks.find((t: any) => t.fileId === id))
                .filter(Boolean);
            return {
                success: true,
                playlist: {
                    ...playlist,
                    coverImage: this.libraryCacheManager.getPlaylistCover(playlistId),
                    trackIds: [...playlist.trackIds],
                    resolvedTrackCount: tracks.length
                },
                tracks
            };
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:deletePlaylist')
    async deletePlaylist(playlistId: string): Promise<{ success: boolean; error?: string }> {
        try {
            await this.syncHelper.ensureLibrarySourcesLoaded();
            const coverFileName = this.libraryCacheManager.getPlaylistCoverFileName(playlistId);
            await this.librarySourceManager.removePlaylistBindings(playlistId);
            this.libraryCacheManager.deletePlaylist(playlistId);
            await this.libraryCacheManager.saveCache();
            await this.playlistCoverStorage.remove(coverFileName).catch(error => {
                console.warn('⚠️ 删除歌单封面快照失败:', error);
            });
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {success: true};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:renamePlaylist')
    async renamePlaylist(playlistId: string, newName: string, description = ''): Promise<{
        success: boolean;
        playlist?: any;
        error?: string
    }> {
        try {
            const playlist = this.libraryCacheManager.renamePlaylist(playlistId, newName, description);
            await this.libraryCacheManager.saveCache();
            this.syncHelper.emitPlaylistsUpdated();
            this.syncHelper.emitSourcesUpdated();
            return {success: true, playlist};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:addTracksToPlaylist')
    async addTracksToPlaylist(playlistId: string, trackIds: string[]): Promise<{
        success: boolean;
        results?: any[];
        coverUpdated?: boolean;
        coverPath?: string;
        error?: string
    }> {
        try {
            if (typeof playlistId !== 'string' || !playlistId.trim() || !Array.isArray(trackIds)
                || !trackIds.every(id => typeof id === 'string' && id.length > 0)) {
                throw new Error(nativeT('errors:invalidArgumentFormat'));
            }

            const results = trackIds.map(id => {
                try {
                    this.libraryCacheManager.addTrackToPlaylist(playlistId, id);
                    return {id, success: true};
                } catch (e: any) {
                    return {id, success: false, error: e.message};
                }
            });
            await this.libraryCacheManager.saveCache();
            const addedTrackIds = results
                .filter(result => result.success)
                .map(result => result.id);
            const coverResult = await this.syncHelper.maybeSetAutomaticPlaylistCover(playlistId, addedTrackIds);
            if (playlistId === FAVORITES_PLAYLIST_ID) {
                this.syncHelper.emitFavoritesChanged(addedTrackIds, true);
            }
            this.syncHelper.emitPlaylistsUpdated();
            return {success: true, results, ...coverResult};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:removeTracksFromPlaylist')
    async removeTracksFromPlaylist(playlistId: string, trackIds: string[]): Promise<{
        success: boolean;
        results?: any[];
        error?: string
    }> {
        try {
            if (typeof playlistId !== 'string' || !playlistId.trim() || !Array.isArray(trackIds)
                || !trackIds.every(id => typeof id === 'string' && id.length > 0)) {
                throw new Error(nativeT('errors:invalidArgumentFormat'));
            }

            await this.syncHelper.ensureLibrarySourcesLoaded();
            const filePaths = trackIds.flatMap(id => {
                const track = this.libraryCacheManager.getTrackByFileId(id);
                return track ? [track.filePath] : [];
            });
            await this.librarySourceManager.excludePlaylistFiles(playlistId, filePaths);
            const results = trackIds.map(id => {
                try {
                    this.libraryCacheManager.removeTrackFromPlaylist(playlistId, id);
                    return {id, success: true};
                } catch (e: any) {
                    return {id, success: false, error: e.message};
                }
            });
            this.syncHelper.recomputePlaylistMembership(playlistId);
            await this.libraryCacheManager.saveCache();
            if (playlistId === FAVORITES_PLAYLIST_ID) {
                this.syncHelper.emitFavoritesChanged(
                    results.filter(result => result.success).map(result => result.id),
                    false
                );
            }
            this.syncHelper.emitPlaylistsUpdated();
            return {success: true, results};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:cleanupPlaylists')
    async cleanupPlaylists(): Promise<{ success: boolean; cleanedCount?: number; error?: string }> {
        try {
            const cleanedCount = this.libraryCacheManager.cleanupPlaylistReferences();
            if (cleanedCount > 0) {
                await this.libraryCacheManager.saveCache();
                this.syncHelper.emitPlaylistsUpdated();
            }
            return {success: true, cleanedCount};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:updatePlaylistCover')
    async updatePlaylistCover(playlistId: string, imagePath: string): Promise<{
        success: boolean;
        coverPath?: string;
        error?: string
    }> {
        let snapshotFileName: string | null = null;
        let previousFileName: string | null = null;
        try {
            const playlist = this.libraryCacheManager.getPlaylistById(playlistId);
            if (!playlist) throw new Error(nativeT('errors:playlistDoesNotExist'));
            if (playlist.systemType === 'favorites') throw new Error(nativeT('errors:thisOperationIsNotSupportedForFavorites'));
            previousFileName = this.libraryCacheManager.getPlaylistCoverFileName(playlistId);
            const snapshot = await this.playlistCoverStorage.importFile(playlistId, imagePath);
            snapshotFileName = snapshot.fileName;
            const success = this.libraryCacheManager.updatePlaylistCover(playlistId, snapshot.fileName);
            if (success) {
                await this.libraryCacheManager.saveCache();
                await this.playlistCoverStorage.remove(previousFileName).catch(error => {
                    console.warn('⚠️ 清理旧歌单封面快照失败:', error);
                });
                this.syncHelper.emitPlaylistsUpdated();
                return {success: true, coverPath: snapshot.filePath};
            }
            await this.playlistCoverStorage.remove(snapshot.fileName);
            return {success: false, error: nativeT('errors:couldNotUpdatePlaylistArtwork')};
        } catch (error: any) {
            if (snapshotFileName) {
                if (previousFileName) {
                    this.libraryCacheManager.updatePlaylistCover(playlistId, previousFileName);
                } else {
                    this.libraryCacheManager.removePlaylistCover(playlistId);
                }
            }
            await this.playlistCoverStorage.remove(snapshotFileName).catch(() => undefined);
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:getPlaylistCover')
    async getPlaylistCover(playlistId: string): Promise<{ success: boolean; coverPath?: string; error?: string }> {
        try {
            const coverPath = this.libraryCacheManager.getPlaylistCover(playlistId) ?? undefined;
            return {success: true, coverPath};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:setPlaylistCoverFromTrack')
    async setPlaylistCoverFromTrack(playlistId: string, trackId: string): Promise<{
        success: boolean;
        coverPath?: string;
        errorCode?: string;
        error?: string;
    }> {
        let snapshotFileName: string | null = null;
        let previousFileName: string | null = null;
        try {
            const playlist = this.libraryCacheManager.getPlaylistById(playlistId);
            if (!playlist) return {success: false, errorCode: 'PLAYLIST_NOT_FOUND', error: nativeT('errors:playlistDoesNotExist')};
            if (playlist.systemType === 'favorites') {
                return {success: false, errorCode: 'SYSTEM_PLAYLIST', error: nativeT('errors:systemPlaylistsDoNotSupportCustomArtwork')};
            }
            if (!playlist.trackIds.includes(trackId)) {
                return {success: false, errorCode: 'TRACK_NOT_IN_PLAYLIST', error: nativeT('errors:trackDoesNotBelongToThisPlaylist')};
            }
            const track = this.libraryCacheManager.getTrackByFileId(trackId);
            if (!track) return {success: false, errorCode: 'TRACK_NOT_FOUND', error: nativeT('errors:trackDoesNotExist')};

            const cover = await this.embeddedCoverService.getCover(track.filePath, this.networkFileAdapter);
            if (!cover) {
                return {success: false, errorCode: 'NO_EMBEDDED_COVER', error: nativeT('errors:thisTrackHasNoEmbeddedArtwork')};
            }

            previousFileName = this.libraryCacheManager.getPlaylistCoverFileName(playlistId);
            const snapshot = await this.playlistCoverStorage.saveSnapshot(playlistId, cover.data);
            snapshotFileName = snapshot.fileName;
            this.libraryCacheManager.updatePlaylistCover(playlistId, snapshot.fileName);
            await this.libraryCacheManager.saveCache();
            await this.playlistCoverStorage.remove(previousFileName).catch(error => {
                console.warn('⚠️ 清理旧歌单封面快照失败:', error);
            });
            this.syncHelper.emitPlaylistsUpdated();
            return {success: true, coverPath: snapshot.filePath};
        } catch (error: any) {
            if (snapshotFileName) {
                if (previousFileName) {
                    this.libraryCacheManager.updatePlaylistCover(playlistId, previousFileName);
                } else {
                    this.libraryCacheManager.removePlaylistCover(playlistId);
                }
                await this.playlistCoverStorage.remove(snapshotFileName).catch(() => undefined);
            }
            return {success: false, errorCode: 'COVER_SNAPSHOT_FAILED', error: error.message};
        }
    }

    @IpcHandle('library:removePlaylistCover')
    async removePlaylistCover(playlistId: string): Promise<{ success: boolean; error?: string }> {
        let coverFileName: string | null = null;
        try {
            coverFileName = this.libraryCacheManager.getPlaylistCoverFileName(playlistId);
            const success = this.libraryCacheManager.removePlaylistCover(playlistId);
            if (success) {
                await this.libraryCacheManager.saveCache();
                await this.playlistCoverStorage.remove(coverFileName).catch(error => {
                    console.warn('⚠️ 删除歌单封面快照失败:', error);
                });
                this.syncHelper.emitPlaylistsUpdated();
                return {success: true};
            }
            return {success: false, error: nativeT('errors:couldNotRemovePlaylistArtwork')};
        } catch (error: any) {
            if (coverFileName) {
                this.libraryCacheManager.updatePlaylistCover(playlistId, coverFileName);
            }
            return {success: false, error: error.message};
        }
    }
}
