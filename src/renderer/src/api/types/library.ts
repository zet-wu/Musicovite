/**
 * 音乐库 API 类型定义
 */


import {FilePath, QueryOptions} from "@api/types/common";

export type CreditRole = 'composer' | 'lyricist' | 'arranger' | 'mixer';

export interface TrackCredits {
    composer?: string[];
    lyricist?: string[];
    arranger?: string[];
    mixer?: string[];
}

export type VocalType = 'vocal' | 'instrumental' | 'unknown';
export type VocalTypeOverride = 'vocal' | 'instrumental';
export type VocalTypeSource = 'manual' | 'tag' | 'language' | 'unknown';
export type LibrarySearchField =
    | 'title'
    | 'artist'
    | 'album'
    | 'composer'
    | 'lyricist'
    | 'arranger'
    | 'mixer'
    | 'fileName';

/**
 * 音乐元数据
 */
export interface Track {
    id?: string;
    fileId?: string;
    title: string;
    artist: string;
    artists?: string[];
    album?: string;
    albumArtist?: string;
    year?: number;
    genre?: string;
    duration?: number;
    trackNumber?: number;
    diskNumber?: number;
    filePath: FilePath;
    path?: FilePath;
    fileName?: string;
    fileSize?: number;
    bitrate?: number;
    sampleRate?: number;
    format?: string;
    codec?: string;
    lossless?: boolean;
    addedAt?: number;
    modifiedAt?: number;
    playCount?: number;
    lastPlayedAt?: number;
    rating?: number;
    favorite?: boolean;
    lyrics?: string;
    lrcText?: string;
    lyricsContent?: string;
    lyricsFormat?: string;
    cover?: string | null;
    credits?: TrackCredits;
    language?: string;
    vocalTypeTag?: VocalTypeOverride;
    vocalTypeOverride?: VocalTypeOverride | null;
    vocalType?: VocalType;
    vocalTypeSource?: VocalTypeSource;
    metadataVersion?: number;

    [key: string]: any;
}

/**
 * 播放列表
 */
export interface Playlist {
    id: string;
    name: string;
    description?: string;
    cover?: string;
    coverImage?: string | null;
    trackCount?: number;
    duration?: number;
    tracks?: Track[];
    trackIds?: string[];
    resolvedTrackCount?: number;
    systemType?: 'favorites';
    createdAt?: number;
    modifiedAt?: number;
}

/**
 * 音乐库统计信息
 */
export interface LibraryStatistics {
    totalTracks: number;
    totalAlbums: number;
    totalArtists: number;
    totalDuration: number;
    totalSize: number;
    lastScanTime?: number;
    cacheSize?: number;
}

/**
 * 获取音乐选项
 */
export interface GetTracksOptions extends QueryOptions {
    albumId?: string;
    artistId?: string;
    genre?: string;
    year?: number;
    favorite?: boolean;
}

/**
 * 缓存统计信息
 */
export interface CacheStatistics extends LibraryStatistics {
    cacheVersion?: string;
    cacheDate?: number;
}
