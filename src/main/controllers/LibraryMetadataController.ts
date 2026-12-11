import {nativeT} from '../services/i18n/Translation';
// 音乐库曲目元数据、封面与收藏控制器

import * as fs from 'fs';
import * as path from 'path';
import {BaseController, Controller, IpcHandle} from '../decorators/IpcHandler';
import {
    CURRENT_METADATA_VERSION,
    LibraryCacheManager,
    CachedTrack
} from '../services/library/LibraryCacheManager';
import {MetadataHandler} from '../services/library/MetadataHandler';
import {EmbeddedCoverService, type EmbeddedCoverResult} from '../services/library/EmbeddedCoverService';
import {NetworkFileAdapter} from '../services/network/NetworkFileAdapter';
import {WindowManager} from '../core/WindowManager';
import type {TrackMetadata, VocalTypeOverride} from '../types/global';
import {LibrarySyncHelper, extractExtendedTrackFields} from './library/LibrarySyncHelper';

@Controller('library-metadata')
export class LibraryMetadataController extends BaseController {
    constructor(
        private libraryCacheManager: LibraryCacheManager,
        private metadataHandler: MetadataHandler,
        private networkFileAdapter: NetworkFileAdapter,
        private windowManager: WindowManager,
        private embeddedCoverService: EmbeddedCoverService,
        private parseMetadata: (filePath: string, adapter?: any, opts?: any) => Promise<TrackMetadata>,
        private syncHelper: LibrarySyncHelper
    ) {
        super();
    }

    @IpcHandle('library:setVocalTypeOverrides')
    async setVocalTypeOverrides(
        filePaths: string[],
        override: VocalTypeOverride | null
    ): Promise<{ success: boolean; updatedTracks?: CachedTrack[]; error?: string }> {
        try {
            if (!Array.isArray(filePaths) || filePaths.length === 0) {
                return {success: false, error: nativeT('errors:invalidArgumentFormat')};
            }
            const updatedTracks = this.libraryCacheManager.setVocalTypeOverrides(filePaths, override);
            await this.libraryCacheManager.saveCache();
            const allTracks = this.libraryCacheManager.getTracks();
            const win = this.windowManager.getMainWindow();
            if (win) {
                win.webContents.send('library:updated', allTracks);
            }
            return {success: true, updatedTracks};
        } catch (error: any) {
            console.error('❌ 设置人声分类覆写失败:', error);
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:getTrackCover')
    async getTrackCover(filePath: string): Promise<EmbeddedCoverResult | null> {
        try {
            if (!filePath) {
                console.warn('⚠️ getTrackCover: 未提供文件路径');
                return null;
            }
            return await this.embeddedCoverService.getCover(filePath, this.networkFileAdapter);
        } catch (error) {
            console.error('❌ 获取内嵌封面失败:', error);
            return null;
        }
    }

    @IpcHandle('library:getTrackMetadata')
    async getTrackMetadata(filePath: string): Promise<any> {
        try {
            if (!filePath) {
                console.warn('⚠️ getTrackMetadata: 未提供文件路径');
                return null;
            }
            const metadata = await this.parseMetadata(filePath, this.networkFileAdapter.isNetworkPath(filePath) ? this.networkFileAdapter : undefined);
            const manualOverride = this.libraryCacheManager.getVocalTypeOverride(filePath) ?? null;
            const vocalType = manualOverride ?? metadata.vocalType ?? 'unknown';
            const vocalTypeSource = manualOverride ? 'manual' : (metadata.vocalTypeSource ?? 'unknown');
            return {
                filePath,
                title: metadata.title, artist: metadata.artist, album: metadata.album,
                duration: metadata.duration, bitrate: metadata.bitrate, sampleRate: metadata.sampleRate,
                year: metadata.year, genre: metadata.genre,
                track: (metadata as any).track, disc: (metadata as any).disc,
                ...extractExtendedTrackFields(metadata),
                vocalType,
                vocalTypeSource,
                vocalTypeOverride: manualOverride,
                cover: metadata.cover ? {format: metadata.cover.format, data: Array.from(metadata.cover.data)} : null,
                embeddedLyrics: metadata.embeddedLyrics
            };
        } catch (error: any) {
            console.error('❌ 获取元数据失败:', error);
            return null;
        }
    }

    @IpcHandle('library:getTrackPlaybackMetadata')
    async getTrackPlaybackMetadata(filePath: string): Promise<any> {
        try {
            if (!filePath) {
                console.warn('⚠️ getTrackPlaybackMetadata: 未提供文件路径');
                return null;
            }

            const cachedTrack = this.libraryCacheManager.getTrackByPath(filePath);
            if (cachedTrack) {
                return {
                    filePath,
                    title: cachedTrack.title,
                    artist: cachedTrack.artist,
                    album: cachedTrack.album,
                    duration: cachedTrack.duration,
                    bitrate: cachedTrack.bitrate,
                    sampleRate: cachedTrack.sampleRate,
                    year: cachedTrack.year,
                    genre: cachedTrack.genre,
                    track: (cachedTrack as any).track,
                    disc: (cachedTrack as any).disc,
                    artists: cachedTrack.artists,
                    albumArtist: cachedTrack.albumArtist,
                    credits: cachedTrack.credits,
                    language: cachedTrack.language,
                    vocalTypeTag: cachedTrack.vocalTypeTag,
                    vocalType: cachedTrack.vocalType,
                    vocalTypeSource: cachedTrack.vocalTypeSource,
                    cover: null,
                    embeddedLyrics: null
                };
            }

            const metadata = await this.parseMetadata(
                filePath,
                this.networkFileAdapter.isNetworkPath(filePath) ? this.networkFileAdapter : undefined,
                {skipCover: true, skipLyrics: true}
            );

            return {
                filePath,
                title: metadata.title,
                artist: metadata.artist,
                album: metadata.album,
                duration: metadata.duration,
                bitrate: metadata.bitrate,
                sampleRate: metadata.sampleRate,
                year: metadata.year,
                genre: metadata.genre,
                track: (metadata as any).track,
                disc: (metadata as any).disc,
                ...extractExtendedTrackFields(metadata),
                cover: null,
                embeddedLyrics: null
            };
        } catch (error: any) {
            console.error('❌ 获取播放元数据失败:', error);
            return null;
        }
    }

    async updateMetadata(filePath: string, metadata: any): Promise<{ success: boolean; updatedMetadata?: any; coverUpdated?: boolean; code?: string; details?: string }> {
        try {
            const {vocalTypeOverride, ...fileMetadata} = metadata || {};
            const hasFileTagUpdates = Object.keys(fileMetadata).some(key => fileMetadata[key] !== undefined);
            const isNetwork = this.networkFileAdapter.isNetworkPath(filePath);
            let result: any = {success: true};

            if (hasFileTagUpdates) {
                if (isNetwork) {
                    result = await this.updateNetworkFileMetadata(filePath, fileMetadata);
                } else {
                    if (!this.metadataHandler.isFormatSupported(filePath)) {
                        return {success: false, code: 'METADATA_UNSUPPORTED_FORMAT', details: path.extname(filePath)};
                    }
                    result = await this.metadataHandler.updateMetadata(filePath, fileMetadata);
                }
            }

            if (result.success) {
                if (vocalTypeOverride !== undefined) {
                    this.libraryCacheManager.setVocalTypeOverride(filePath, vocalTypeOverride);
                }

                let newStats: any;
                let parsedMeta: TrackMetadata | null = null;
                if (hasFileTagUpdates) {
                    try {
                        newStats = isNetwork
                            ? await this.networkFileAdapter.stat(filePath)
                            : await fs.promises.stat(filePath);
                    } catch {
                        // stat 失败时沿用原有文件状态
                    }
                    try {
                        parsedMeta = await this.parseMetadata(
                            filePath,
                            isNetwork ? this.networkFileAdapter : undefined,
                            {skipCover: true, skipLyrics: true}
                        );
                    } catch {
                        // 重新解析失败时回退到下面的请求字段补丁
                    }
                }

                if (parsedMeta) {
                    this.libraryCacheManager.updateTrackInCache(filePath, {
                        title: parsedMeta.title,
                        artist: parsedMeta.artist,
                        album: parsedMeta.album,
                        year: parsedMeta.year,
                        genre: Array.isArray(parsedMeta.genre) ? parsedMeta.genre.join(', ') : parsedMeta.genre,
                        metadataVersion: CURRENT_METADATA_VERSION,
                        ...extractExtendedTrackFields(parsedMeta)
                    }, newStats);
                } else if (hasFileTagUpdates) {
                    const fallbackPatch: Record<string, any> = {};
                    if (fileMetadata.title !== undefined) fallbackPatch.title = fileMetadata.title;
                    if (fileMetadata.artist !== undefined) fallbackPatch.artist = fileMetadata.artist;
                    if (fileMetadata.album !== undefined) fallbackPatch.album = fileMetadata.album;
                    if (fileMetadata.year !== undefined) fallbackPatch.year = fileMetadata.year;
                    if (fileMetadata.genre !== undefined) fallbackPatch.genre = fileMetadata.genre;
                    if (fileMetadata.artists !== undefined) fallbackPatch.artists = fileMetadata.artists;
                    if (fileMetadata.language !== undefined) fallbackPatch.language = fileMetadata.language || undefined;
                    if (fileMetadata.vocalTypeTag !== undefined) fallbackPatch.vocalTypeTag = fileMetadata.vocalTypeTag || undefined;
                    if (
                        fileMetadata.composer !== undefined ||
                        fileMetadata.lyricist !== undefined ||
                        fileMetadata.arranger !== undefined ||
                        fileMetadata.mixer !== undefined
                    ) {
                        const existingCredits = this.libraryCacheManager.getTrackByPath(filePath)?.credits;
                        fallbackPatch.credits = {
                            composer: fileMetadata.composer ?? existingCredits?.composer ?? [],
                            lyricist: fileMetadata.lyricist ?? existingCredits?.lyricist ?? [],
                            arranger: fileMetadata.arranger ?? existingCredits?.arranger ?? [],
                            mixer: fileMetadata.mixer ?? existingCredits?.mixer ?? []
                        };
                    }
                    this.libraryCacheManager.updateTrackInCache(filePath, fallbackPatch, newStats);
                }

                await this.libraryCacheManager.saveCache();
                this.syncHelper.emitPlaylistsUpdated();
                const allTracks = this.libraryCacheManager.getTracks();
                const win = this.windowManager.getMainWindow();
                if (win) {
                    win.webContents.send('library:updated', allTracks);
                }

                const cachedAfter = this.libraryCacheManager.getTrackByPath(filePath);
                return {
                    success: true,
                    updatedMetadata: cachedAfter ? {
                        fileId: cachedAfter.fileId,
                        fileSize: cachedAfter.fileSize,
                        lastModified: cachedAfter.lastModified,
                        filePath,
                        title: cachedAfter.title,
                        artist: cachedAfter.artist,
                        artists: cachedAfter.artists,
                        album: cachedAfter.album,
                        year: cachedAfter.year,
                        genre: cachedAfter.genre,
                        credits: cachedAfter.credits,
                        language: cachedAfter.language,
                        vocalTypeTag: cachedAfter.vocalTypeTag,
                        vocalType: cachedAfter.vocalType,
                        vocalTypeSource: cachedAfter.vocalTypeSource
                    } : {
                        filePath,
                        title: fileMetadata.title,
                        artist: fileMetadata.artist,
                        album: fileMetadata.album,
                        year: fileMetadata.year,
                        genre: fileMetadata.genre
                    },
                    coverUpdated: !!fileMetadata.cover
                };
            }
            return {success: false, code: isNetwork ? 'METADATA_NETWORK_FAILED' : 'METADATA_UPDATE_FAILED', details: result.error};
        } catch (error: any) {
            return {success: false, code: ['EACCES', 'EPERM'].includes(error.code) ? 'METADATA_PERMISSION_DENIED' : 'METADATA_UPDATE_FAILED', details: error.message};
        }
    }

    @IpcHandle('library:setTrackFavorite')
    async setTrackFavorite(trackFileId: string, favorite: boolean): Promise<{
        success: boolean;
        favorite?: boolean;
        error?: string;
    }> {
        try {
            const finalState = this.libraryCacheManager.setTrackFavorite(trackFileId, favorite);
            await this.libraryCacheManager.saveCache();
            this.syncHelper.emitFavoritesChanged([trackFileId], finalState);
            return {success: true, favorite: finalState};
        } catch (error: any) {
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('library:updateTrackMetadata')
    async updateTrackMetadata(data: any): Promise<any> {
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.filePath !== 'string' || !data.filePath) {
            return {success: false, error: nativeT('errors:invalidArgumentFormat')};
        }
        const {filePath, ...metadata} = data;
        return this.updateMetadata(filePath, metadata);
    }

    private async updateNetworkFileMetadata(filePath: string, metadata: any): Promise<any> {
        const os = require('os');
        const tempFilePath = path.join(os.tmpdir(), `musicbox_net_${Date.now()}${path.extname(filePath)}`);
        try {
            const buffer = await this.networkFileAdapter.readFile(filePath);
            await fs.promises.writeFile(tempFilePath, buffer);
            const result = await this.metadataHandler.updateMetadata(tempFilePath, metadata);
            if (!result.success) throw new Error(result.error || nativeT('errors:couldNotUpdateTemporaryFileMetadata'));
            const modifiedBuffer = await fs.promises.readFile(tempFilePath);
            await this.networkFileAdapter.writeFile(filePath, modifiedBuffer);
            return {success: true, method: '网络文件临时编辑'};
        } catch (error: any) {
            console.error(`❌ 网络文件元数据更新失败: ${error.message}`);
            throw error;
        } finally {
            await fs.promises.unlink(tempFilePath).catch(() => undefined);
        }
    }
}
