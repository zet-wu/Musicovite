import {t} from '@/shared/i18n';

import type {Track, VocalTypeOverride} from "@api/types/library";
import {appNotificationService} from "@/features/appShell/service";
import {coverLookupService} from "@/features/mediaAssets/service/CoverLookupService";
import {coverUpdateManager} from "@/features/mediaAssets/service/CoverUpdateManager";
import {mediaImageSelectionService} from "@/features/media/service";
import {libraryDataService} from "./LibraryDataService";

export type EditableTrackMetadata = Omit<Track, 'cover' | 'year'> & {
    cover?: string | {data?: ArrayLike<number> | ArrayBuffer; format?: string; [key: string]: unknown} | null;
    year?: string | number;
};

export interface MetadataUpdatePayload {
    filePath: string;
    title: string;
    artist: string;
    album: string;
    year: string | null;
    genre: string | null;
    artists?: string[];
    composer?: string[];
    lyricist?: string[];
    arranger?: string[];
    mixer?: string[];
    language?: string | null;
    vocalTypeTag?: VocalTypeOverride | null;
    vocalTypeOverride?: VocalTypeOverride | null;
    cover?: number[];
}

export interface MetadataUpdateResult {
    success: boolean;
    code?: string;
    details?: string;
    updatedMetadata?: EditableTrackMetadata;
    coverUpdated?: boolean;
}

export interface SelectedCoverFileResult {
    canceled: boolean;
    file?: File;
    error?: string;
}

export interface SaveTrackMetadataResult {
    track: EditableTrackMetadata;
    updatedData: MetadataUpdatePayload & Partial<EditableTrackMetadata>;
}

export class TrackMetadataEditService {
    async loadFreshTrackMetadata(filePath: string): Promise<EditableTrackMetadata | null> {
        if (!filePath) return null;
        try {
            const fresh = await libraryDataService.getTrackMetadata(filePath);
            return fresh ? (fresh as EditableTrackMetadata) : null;
        } catch (error) {
            console.warn('⚠️ TrackMetadataEditService: 获取最新元数据失败，回退至缓存数据:', error);
            return null;
        }
    }

    async loadCover(track: EditableTrackMetadata): Promise<string | null> {
        const result = await coverLookupService.getCover(track.title, track.artist, track.album, track.filePath);
        return result.success && typeof result.imageUrl === 'string' ? result.imageUrl : null;
    }

    async selectCoverFile(): Promise<SelectedCoverFileResult> {
        try {
            const result = await mediaImageSelectionService.selectImageData(5 * 1024 * 1024);
            if (result.canceled) {
                return {canceled: true};
            }

            if (!result.success || !result.data) {
                return {canceled: false, error: result.error || t('messages:couldNotSelectArtwork')};
            }

            const uint8Array = new Uint8Array(result.data);
            return {
                canceled: false,
                file: new File([uint8Array], result.fileName || 'cover.jpg', {type: result.mimeType || 'image/jpeg'})
            };
        } catch (error) {
            return {canceled: false, error: this.toSelectCoverErrorMessage(error)};
        }
    }

    async saveTrackMetadata(
        track: EditableTrackMetadata,
        payload: MetadataUpdatePayload,
        selectedCoverFile: File | null
    ): Promise<SaveTrackMetadataResult> {
        const updatedData: MetadataUpdatePayload = {...payload};

        if (selectedCoverFile) {
            try {
                const arrayBuffer = await selectedCoverFile.arrayBuffer();
                updatedData.cover = Array.from(new Uint8Array(arrayBuffer));
                console.log('🖼️ TrackMetadataEditService: 封面数据准备完成');
            } catch (error) {
                console.error('❌ TrackMetadataEditService: 封面数据处理失败', error);
                throw new Error(t('audit:coverProcessingFailed'));
            }
        }

        console.log('📝 TrackMetadataEditService: 开始保存歌曲信息', updatedData.title);
        const result = await libraryDataService.updateTrackMetadata(updatedData) as MetadataUpdateResult;
        if (!result.success) {
            throw Object.assign(new Error(result.details || ''), {code: result.code || 'METADATA_UPDATE_FAILED'});
        }

        if (selectedCoverFile && result.updatedMetadata?.cover) {
            track.cover = await this.resolveUpdatedCover(result.updatedMetadata);
        }

        const safeUpdatedData = {
            ...(result.updatedMetadata || updatedData),
            cover: track.cover
        } as MetadataUpdatePayload & Partial<EditableTrackMetadata>;

        if (result.coverUpdated) {
            await this.refreshUpdatedCover(track, safeUpdatedData);
        }

        return {
            track,
            updatedData: safeUpdatedData
        };
    }

    showError(message: string): void {
        appNotificationService.showError(message);
    }

    private async resolveUpdatedCover(updatedMetadata: EditableTrackMetadata): Promise<string | null> {
        try {
            const coverResult = await coverLookupService.getCover(
                updatedMetadata.title,
                updatedMetadata.artist,
                updatedMetadata.album,
                updatedMetadata.filePath
            );

            return coverResult.success && typeof coverResult.imageUrl === 'string'
                ? coverResult.imageUrl
                : null;
        } catch (error) {
            console.error('获取封面URL失败:', error);
            return null;
        }
    }

    private async refreshUpdatedCover(
        track: EditableTrackMetadata,
        updatedData: MetadataUpdatePayload & Partial<EditableTrackMetadata>
    ): Promise<void> {
        console.log('🖼️ TrackMetadataEditService: 检测到封面更新，触发刷新');
        try {
            await coverUpdateManager.refreshCover(
                track.filePath,
                updatedData.title || track.title,
                updatedData.artist || track.artist,
                updatedData.album || track.album
            );
        } catch (error) {
            console.warn('⚠️ TrackMetadataEditService: 封面刷新失败:', error);
        }
    }

    private toSelectCoverErrorMessage(error: unknown): string {
        const message = error instanceof Error ? error.message : String(error || '');
        if (message.includes('Cannot read properties of undefined')) {
            return t('messages:artworkSelectionIsUnavailableRestartTheAppAndTryAgain');
        }
        if (message.includes('dialog')) {
            return t('messages:couldNotOpenTheArtworkFilePicker');
        }
        if (message.includes('fs')) {
            return t('messages:couldNotAccessTheArtworkFile');
        }
        return t('dynamic:artworkSelectionFailed', {details: message || t('messages:unknownError')});
    }
}

export const trackMetadataEditService = new TrackMetadataEditService();
