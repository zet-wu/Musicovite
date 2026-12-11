import {libraryGateway} from '@/infrastructure/electron';
import type {Result, Unsubscribe} from '@api/types/common';
import type {
    EmbeddedTrackCover,
    LibraryDirectoryOverview,
    LibraryImportResult,
    LibraryIndexRebuildResult,
    LibrarySource,
    PlaylistSourceBinding
} from '@api/types/electron';
import type {CacheStatistics, GetTracksOptions, LibrarySearchField, Playlist, Track, VocalTypeOverride} from '@api/types/library';

export type PlaylistMutationResult = {
    success: boolean;
    playlist?: Playlist;
    error?: string;
};

export type LibraryTrackMutationResult = {
    success: boolean;
    track?: Track;
    error?: string;
    isNew?: boolean;
};

export type PlaylistDetailResult = {
    success: boolean;
    playlist?: Playlist;
    tracks?: Track[];
    error?: string;
};

export type PlaylistCoverDataResult = {
    success: boolean;
    coverPath?: string;
    errorCode?: string;
    error?: string;
};

export class LibraryDataService {
    async getTracks(options: GetTracksOptions = {}): Promise<Track[]> {
        return libraryGateway.getTracks(options);
    }

    async getTracksByLibrarySource(sourceId: string): Promise<Track[]> {
        return libraryGateway.getTracksByLibrarySource(sourceId);
    }

    async loadCachedTracks(): Promise<Track[]> {
        return libraryGateway.loadCachedTracks();
    }

    async searchLibrary(query: string, fields?: LibrarySearchField[]): Promise<Track[]> {
        return libraryGateway.search(query, fields);
    }

    async getTrackMetadata(filePath: string): Promise<Track | null> {
        return libraryGateway.getTrackMetadata(filePath);
    }

    async getTrackCover(filePath: string): Promise<EmbeddedTrackCover | null> {
        return libraryGateway.getTrackCover(filePath);
    }

    async getTrackPlaybackMetadata(filePath: string): Promise<Track | null> {
        return libraryGateway.getTrackPlaybackMetadata(filePath);
    }

    async updateTrackMetadata(data: unknown): Promise<{success: boolean; code?: string; details?: string; updatedMetadata?: Track}> {
        return libraryGateway.updateTrackMetadata(data);
    }

    async setVocalTypeOverrides(filePaths: string[], override: VocalTypeOverride | null): Promise<{success: boolean; updatedTracks?: Track[]; error?: string}> {
        return libraryGateway.setVocalTypeOverrides(filePaths, override);
    }

    async getCacheStatistics(): Promise<CacheStatistics | null> {
        return libraryGateway.getCacheStatistics();
    }

    async hasCachedLibrary(): Promise<boolean> {
        const stats = await this.getCacheStatistics();
        return stats !== null && stats.totalTracks > 0;
    }

    async rebuildLibraryIndex(): Promise<LibraryIndexRebuildResult> {
        return libraryGateway.rebuildLibraryIndex();
    }

    async clearIgnoreList(): Promise<Result> {
        return libraryGateway.clearIgnoreList();
    }

    async getPlaylists(): Promise<Playlist[]> {
        return libraryGateway.getPlaylists();
    }

    async createPlaylist(name: string, description = ''): Promise<PlaylistMutationResult> {
        return libraryGateway.createPlaylist(name, description);
    }

    async deletePlaylist(playlistId: string): Promise<Result> {
        return libraryGateway.deletePlaylist(playlistId);
    }

    async renamePlaylist(playlistId: string, newName: string, description = ''): Promise<PlaylistMutationResult> {
        return libraryGateway.renamePlaylist(playlistId, newName, description);
    }

    async addToPlaylist(playlistId: string, trackIds: string | string[]): Promise<Result> {
        return libraryGateway.addTracksToPlaylist(playlistId, Array.isArray(trackIds) ? trackIds : [trackIds]);
    }

    async removeFromPlaylist(playlistId: string, trackIds: string | string[]): Promise<Result> {
        return libraryGateway.removeTracksFromPlaylist(playlistId, Array.isArray(trackIds) ? trackIds : [trackIds]);
    }

    async removeTrack(trackFileId: string): Promise<Result> {
        return libraryGateway.removeTrack(trackFileId);
    }

    async scanDirectory(path: string): Promise<boolean> {
        return libraryGateway.scanDirectory(path);
    }

    async importLibraryFiles(paths: string[], targetPlaylistId?: string): Promise<LibraryImportResult> {
        return libraryGateway.importLibraryFiles(paths, targetPlaylistId);
    }

    async getPlaylistBindings(playlistId: string): Promise<PlaylistSourceBinding[]> {
        return libraryGateway.getPlaylistBindings(playlistId);
    }

    async getLibraryDirectoryOverviews(): Promise<LibraryDirectoryOverview[]> {
        return libraryGateway.getLibraryDirectoryOverviews();
    }

    async registerLibraryDirectory(
        directoryPath: string
    ): Promise<Result & {source?: LibrarySource}> {
        return libraryGateway.registerLibraryDirectory(directoryPath);
    }

    async removeLibraryDirectory(
        directoryPath: string
    ): Promise<Result & {removedTrackCount?: number}> {
        return libraryGateway.removeLibraryDirectory(directoryPath);
    }

    async removeLibrarySource(
        sourceId: string
    ): Promise<Result & {removedTrackCount?: number}> {
        return libraryGateway.removeLibrarySource(sourceId);
    }

    async rescanLibrarySource(sourceId: string): Promise<Result> {
        return libraryGateway.rescanLibrarySource(sourceId);
    }

    async bindDirectoryToPlaylist(
        playlistId: string,
        directoryPath: string
    ): Promise<Result & {binding?: PlaylistSourceBinding}> {
        return libraryGateway.bindDirectoryToPlaylist(playlistId, directoryPath);
    }

    async bindLibrarySourceToPlaylist(
        playlistId: string,
        sourceId: string
    ): Promise<Result & {binding?: PlaylistSourceBinding}> {
        return libraryGateway.bindLibrarySourceToPlaylist(playlistId, sourceId);
    }

    onSourcesUpdated(handler: () => void): Unsubscribe {
        return libraryGateway.onSourcesUpdated(handler);
    }

    async unbindDirectoryFromPlaylist(
        bindingId: string,
        mode: 'keep' | 'remove'
    ): Promise<Result> {
        return libraryGateway.unbindDirectoryFromPlaylist(bindingId, mode);
    }

    async rescanPlaylistBinding(bindingId: string): Promise<Result> {
        return libraryGateway.rescanPlaylistBinding(bindingId);
    }

    async restorePlaylistBindingExclusions(
        bindingId: string
    ): Promise<Result & {restoredCount?: number}> {
        return libraryGateway.restorePlaylistBindingExclusions(bindingId);
    }

    async scanNetworkDrive(driveId: string | number, relativePath = '/'): Promise<boolean> {
        return libraryGateway.scanNetworkDrive(driveId, relativePath);
    }

    async scanSingleFile(networkPath: string): Promise<LibraryTrackMutationResult> {
        return libraryGateway.scanSingleFile(networkPath);
    }

    async addTrackToLibrary(audioFile: Partial<Track> | unknown): Promise<LibraryTrackMutationResult> {
        return libraryGateway.addTrackToLibrary(audioFile);
    }

    async getTracksByDrive(driveId: string): Promise<Track[]> {
        return libraryGateway.getTracksByDrive(driveId);
    }

    async removeTracksByDrive(driveId: string): Promise<Result> {
        return libraryGateway.removeTracksByDrive(driveId);
    }

    async getPlaylistDetail(playlistId: string): Promise<PlaylistDetailResult> {
        return libraryGateway.getPlaylistDetail(playlistId);
    }

    async updatePlaylistCover(playlistId: string, imagePath: string): Promise<PlaylistCoverDataResult> {
        return libraryGateway.updatePlaylistCover(playlistId, imagePath);
    }

    async setPlaylistCoverFromTrack(playlistId: string, trackId: string): Promise<PlaylistCoverDataResult> {
        return libraryGateway.setPlaylistCoverFromTrack(playlistId, trackId);
    }

    async getPlaylistCover(playlistId: string): Promise<PlaylistCoverDataResult> {
        return libraryGateway.getPlaylistCover(playlistId);
    }

    async removePlaylistCover(playlistId: string): Promise<Result> {
        return libraryGateway.removePlaylistCover(playlistId);
    }

    async getTracksByAlbum(albumId: string): Promise<Track[]> {
        return this.getTracks({albumId});
    }

    async getTracksByArtist(artistId: string): Promise<Track[]> {
        return this.getTracks({artistId});
    }

    async getFavoriteTracks(): Promise<Track[]> {
        return this.getTracks({favorite: true});
    }

    async getTracksByGenre(genre: string): Promise<Track[]> {
        return this.getTracks({genre});
    }

    async getTracksByYear(year: number): Promise<Track[]> {
        return this.getTracks({year});
    }

    async getRecentlyAddedTracks(limit: number = 50): Promise<Track[]> {
        const tracks = await this.getTracks();
        return tracks
            .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
            .slice(0, limit);
    }

    async getRecentlyPlayedTracks(limit: number = 50): Promise<Track[]> {
        const tracks = await this.getTracks();
        return tracks
            .filter(track => track.lastPlayedAt)
            .sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0))
            .slice(0, limit);
    }

    async getMostPlayedTracks(limit: number = 50): Promise<Track[]> {
        const tracks = await this.getTracks();
        return tracks
            .filter(track => track.playCount && track.playCount > 0)
            .sort((a, b) => (b.playCount || 0) - (a.playCount || 0))
            .slice(0, limit);
    }
}

export const libraryDataService = new LibraryDataService();
