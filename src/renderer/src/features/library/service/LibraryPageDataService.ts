import {t, getLocale} from '@/shared/i18n';
import type {CreditRole, Track} from "@api/types/library";
import {coverLookupService} from "@/features/mediaAssets/service/CoverLookupService";
import {libraryDataService} from "./LibraryDataService";

export const ALL_CREDIT_ROLES: CreditRole[] = ['composer', 'lyricist', 'arranger', 'mixer'];

export interface LibraryArtistInfo {
    name: string;
    tracks: Track[];
    albums: Set<string>;
    totalDuration: number;
    cover: string | null;
}

export interface LibraryCreatorInfo extends LibraryArtistInfo {
    roles: CreditRole[];
}

export interface LibraryAlbumItem {
    key: string;
    name: string;
    artist: string;
    year: string | number | null;
    cover: string | null;
    tracks: Track[];
    totalDuration: number;
    album?: string;
    variousArtists?: boolean;
}

export interface AlbumGroupingOptions {
    splitByArtist?: boolean;
}

export type SortDirection = 'asc' | 'desc';
export type ArtistSortKey = 'name' | 'tracks';
export type AlbumSortKey = 'name' | 'artist' | 'tracks' | 'year';

export interface CoverLookupResult {
    success?: boolean;
    imageUrl?: string;
    error?: string;
}

export interface StatisticsPageData {
    tracks: Track[];
}

export class LibraryPageDataService {
    async getTracks(): Promise<Track[]> {
        return await libraryDataService.getTracks();
    }

    async getHomeTracks(): Promise<Track[]> {
        return await this.getTracks();
    }

    async getArtists(): Promise<{tracks: Track[]; artists: LibraryArtistInfo[]}> {
        const tracks = await this.getTracks();
        return {
            tracks,
            artists: this.buildArtists(tracks)
        };
    }

    async getCreators(roles: CreditRole[] = ALL_CREDIT_ROLES): Promise<{tracks: Track[]; creators: LibraryCreatorInfo[]}> {
        const tracks = await this.getTracks();
        return {
            tracks,
            creators: this.buildCreators(tracks, roles)
        };
    }

    async getAlbums(
        sortBy: AlbumSortKey = 'name',
        sortDirection: SortDirection = 'asc',
        options: AlbumGroupingOptions = {}
    ): Promise<{tracks: Track[]; albums: LibraryAlbumItem[]}> {
        const tracks = await this.getTracks();
        const albums = this.buildAlbums(tracks, options);
        this.sortAlbums(albums, sortBy, sortDirection);
        return {tracks, albums};
    }

    async getStatisticsPageData(): Promise<StatisticsPageData> {
        return {tracks: await this.getTracks()};
    }

    async findArtistCover(artistName: string): Promise<CoverLookupResult> {
        return await coverLookupService.getCover('', artistName.trim(), '', null, false) as CoverLookupResult;
    }

    async findAlbumCover(artistName: string, albumName: string): Promise<CoverLookupResult> {
        return await coverLookupService.getCover('', artistName.trim(), albumName.trim(), null, false) as CoverLookupResult;
    }

    async findCollectionCover(
        tracks: Track[],
        artistName: string,
        albumName: string,
        allowNetwork: boolean,
        signal?: AbortSignal
    ): Promise<CoverLookupResult> {
        for (const track of tracks) {
            signal?.throwIfAborted();
            if (!track.filePath) continue;
            const result = await coverLookupService.getCover(
                track.title,
                track.artist,
                track.album,
                track.filePath,
                false,
                {allowNetwork: false, signal}
            ) as CoverLookupResult;
            if (result.success && result.imageUrl) {
                track.cover = result.imageUrl;
                return result;
            }
        }

        if (!allowNetwork) {
            return {success: false, error: t('messages:automaticOnlineArtworkLookupIsDisabled')};
        }
        return await coverLookupService.getCover(
            '',
            artistName.trim(),
            albumName.trim(),
            null,
            false,
            {allowNetwork: true, signal}
        ) as CoverLookupResult;
    }

    buildArtists(tracks: Track[]): LibraryArtistInfo[] {
        const artistMap = new Map<string, LibraryArtistInfo>();
        tracks.forEach((track) => {
            // 优先使用 Picard 写入的多值 ARTISTS，缺失时回退至单值 artist
            const rawNames = Array.isArray(track.artists) && track.artists.length > 0
                ? track.artists.map(name => String(name || '').trim()).filter(Boolean)
                : [];
            const artistNames = rawNames.length > 0
                ? Array.from(new Set(rawNames))
                : [track.artist || ''];

            for (const artistName of artistNames) {
                if (!artistMap.has(artistName)) {
                    artistMap.set(artistName, {
                        name: artistName,
                        tracks: [],
                        albums: new Set(),
                        totalDuration: 0,
                        cover: null
                    });
                }

                const artist = artistMap.get(artistName)!;
                artist.tracks.push(track);
                artist.totalDuration += track.duration || 0;

                if (track.album) {
                    artist.albums.add(track.album);
                }

                if (!artist.cover && track.cover) {
                    artist.cover = track.cover;
                }
            }
        });

        return Array.from(artistMap.values())
            .sort((a, b) => a.name.localeCompare(b.name, getLocale()));
    }

    buildCreators(tracks: Track[], activeRoles: CreditRole[] = ALL_CREDIT_ROLES): LibraryCreatorInfo[] {
        const rolesToScan = activeRoles.filter((role): role is CreditRole => ALL_CREDIT_ROLES.includes(role));
        if (rolesToScan.length === 0) {
            return [];
        }

        const creatorMap = new Map<string, {
            info: LibraryCreatorInfo;
            roleSet: Set<CreditRole>;
            trackKeys: Set<string>;
        }>();

        tracks.forEach((track, trackIdx) => {
            const credits = track.credits;
            if (!credits) return;

            const trackKey = track.filePath || track.fileId || track.id || `__idx_${trackIdx}`;

            for (const role of rolesToScan) {
                const people = credits[role];
                if (!Array.isArray(people) || people.length === 0) continue;

                for (const rawName of people) {
                    const creatorName = String(rawName || '').trim();
                    if (!creatorName) continue;

                    let entry = creatorMap.get(creatorName);
                    if (!entry) {
                        entry = {
                            info: {
                                name: creatorName,
                                tracks: [],
                                albums: new Set(),
                                totalDuration: 0,
                                cover: null,
                                roles: []
                            },
                            roleSet: new Set<CreditRole>(),
                            trackKeys: new Set<string>()
                        };
                        creatorMap.set(creatorName, entry);
                    }

                    entry.roleSet.add(role);
                    if (!entry.trackKeys.has(trackKey)) {
                        entry.trackKeys.add(trackKey);
                        entry.info.tracks.push(track);
                        entry.info.totalDuration += track.duration || 0;
                        if (track.album) {
                            entry.info.albums.add(track.album);
                        }
                        if (!entry.info.cover && track.cover) {
                            entry.info.cover = track.cover;
                        }
                    }
                }
            }
        });

        const result: LibraryCreatorInfo[] = [];
        for (const entry of creatorMap.values()) {
            entry.info.roles = ALL_CREDIT_ROLES.filter(role => entry.roleSet.has(role));
            result.push(entry.info);
        }

        return result.sort((a, b) => a.name.localeCompare(b.name, getLocale()));
    }

    sortCreators(
        creators: LibraryCreatorInfo[],
        sortBy: ArtistSortKey,
        direction: SortDirection
    ): void {
        this.sortArtists(creators, sortBy, direction);
    }

    sortArtists(
        artists: LibraryArtistInfo[],
        sortBy: ArtistSortKey,
        direction: SortDirection
    ): void {
        const multiplier = direction === 'asc' ? 1 : -1;
        artists.sort((a, b) => {
            const result = sortBy === 'tracks'
                ? a.tracks.length - b.tracks.length
                : a.name.localeCompare(b.name, getLocale());
            return result === 0
                ? a.name.localeCompare(b.name, getLocale())
                : result * multiplier;
        });
    }

    buildAlbums(tracks: Track[], options: AlbumGroupingOptions = {}): LibraryAlbumItem[] {
        const map = new Map<string, LibraryAlbumItem>();
        tracks.forEach(track => {
            const rawAlbumName = String(track.album || '').trim();
            const albumName = rawAlbumName || '';
            const albumArtist = String(track.albumArtist || track.albumartist || track.artist || '').trim();
            const normalizedAlbumName = this.normalizeGroupingValue(albumName);
            const normalizedArtist = this.normalizeGroupingValue(albumArtist);
            const shouldIncludeArtist = options.splitByArtist === true || !rawAlbumName;
            const key = shouldIncludeArtist
                ? `${normalizedAlbumName}:::${normalizedArtist}`
                : normalizedAlbumName;
            if (!map.has(key)) {
                map.set(key, {
                    key,
                    name: albumName,
                    artist: albumArtist,
                    year: track.year || null,
                    cover: track.cover || null,
                    tracks: [],
                    totalDuration: 0
                });
            }

            const album = map.get(key)!;
            album.tracks.push(track);
            if (album.artist !== albumArtist) {
                album.variousArtists = true;
                album.artist = '';
            }
            album.totalDuration += track.duration || 0;
            if (!album.cover && track.cover) album.cover = track.cover;
            if (!album.year && track.year) album.year = track.year;
        });

        const albums = Array.from(map.values());
        albums.forEach((album) => {
            album.tracks.sort((a, b) => {
                const diskA = Number(a.diskNumber ?? a.disc ?? 0);
                const diskB = Number(b.diskNumber ?? b.disc ?? 0);
                const trackA = Number(a.trackNumber ?? a.track ?? 0);
                const trackB = Number(b.trackNumber ?? b.track ?? 0);
                return diskA - diskB || trackA - trackB;
            });
        });
        return albums;
    }

    sortAlbums(
        albums: LibraryAlbumItem[],
        sortBy: AlbumSortKey,
        direction: SortDirection
    ): void {
        const multiplier = direction === 'asc' ? 1 : -1;
        albums.sort((a, b) => {
            if (sortBy === 'year') {
                const yearA = Number(a.year || 0);
                const yearB = Number(b.year || 0);
                if (!yearA || !yearB) {
                    if (!yearA && !yearB) return a.name.localeCompare(b.name, getLocale());
                    return yearA ? -1 : 1;
                }
                const result = yearA - yearB;
                return result === 0 ? a.name.localeCompare(b.name, getLocale()) : result * multiplier;
            }

            const result = sortBy === 'artist'
                ? a.artist.localeCompare(b.artist, getLocale())
                : sortBy === 'tracks'
                    ? a.tracks.length - b.tracks.length
                    : a.name.localeCompare(b.name, getLocale());
            return result === 0
                ? a.name.localeCompare(b.name, getLocale())
                : result * multiplier;
        });
    }

    private normalizeGroupingValue(value: string): string {
        return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    }
}

export const libraryPageDataService = new LibraryPageDataService();
