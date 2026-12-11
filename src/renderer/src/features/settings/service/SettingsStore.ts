import {cacheManager} from "@/shared/cache";
import type {MusicBoxSettings} from "@api/types/settings";
import type {
    AlbumViewMode,
    ArtistViewMode,
    FolderSourceViewMode,
    PlaylistInfoAlignment,
    PlaylistViewMode
} from "@api/types/settings";

export type SettingValue = string | number | boolean | object | null | undefined;

export interface SettingsInitialValues {
    autoplay: boolean;
    rememberPosition: boolean;
    playlistInfoAlignment: PlaylistInfoAlignment;
    desktopLyrics: boolean;
    statistics: boolean;
    recentPlay: boolean;
    artistsPage: boolean;
    creatorsPage: boolean;
    albumsPage: boolean;
    artistViewMode: ArtistViewMode;
    albumViewMode: AlbumViewMode;
    playlistViewMode: PlaylistViewMode;
    folderSourceViewMode: FolderSourceViewMode;
    splitAlbumsByArtist: boolean;
    showTrackCovers: boolean;
    autoFetchMissingTrackCovers: boolean;
    gaplessPlayback: boolean;
    systemTray: boolean;
    trayCloseBehavior: string;
    trayStartMinimized: boolean;
    networkDriveEnabled: boolean;
    lyricsDirectory: string;
}

export interface SettingsSyncEvents {
    desktopLyricsEnabled: boolean;
    statisticsEnabled: boolean;
    recentPlayEnabled: boolean;
    artistsPageEnabled: boolean;
    creatorsPageEnabled: boolean;
    albumsPageEnabled: boolean;
    gaplessPlaybackEnabled: boolean;
    networkDriveEnabled: boolean;
}

class SettingsStore {
    private readonly cacheKey = 'musicbox-settings';

    load(): MusicBoxSettings {
        return this.withoutLanguage(cacheManager.getLocalCache<MusicBoxSettings>(this.cacheKey) || {});
    }

    private withoutLanguage(settings: MusicBoxSettings): MusicBoxSettings {
        return Object.fromEntries(Object.entries(settings).filter(([key]) => key !== 'language'));
    }

    save(settings: MusicBoxSettings): void {
        cacheManager.setLocalCache(this.cacheKey, this.withoutLanguage(settings));
    }

    update(settings: MusicBoxSettings, key: string, value: SettingValue): MusicBoxSettings {
        const nextSettings = {
            ...settings,
            [key]: value
        };
        this.save(nextSettings);
        return nextSettings;
    }

    get<T = unknown>(settings: MusicBoxSettings, key: string, defaultValue: T | null = null): T | null {
        return (settings[key] !== undefined ? settings[key] : defaultValue) as T | null;
    }

    getInitialValues(settings: MusicBoxSettings): SettingsInitialValues {
        return {
            autoplay: this.getBoolean(settings, 'autoplay', false),
            rememberPosition: this.getBoolean(settings, 'rememberPosition', false),
            playlistInfoAlignment: this.getPlaylistInfoAlignment(settings),
            desktopLyrics: this.getBoolean(settings, 'desktopLyrics', true),
            statistics: this.getBoolean(settings, 'statistics', true),
            recentPlay: this.getBoolean(settings, 'recentPlay', true),
            artistsPage: this.getBoolean(settings, 'artistsPage', true),
            creatorsPage: this.getBoolean(settings, 'creatorsPage', true),
            albumsPage: this.getBoolean(settings, 'albumsPage', true),
            artistViewMode: settings.artistViewMode === 'list' ? 'list' : 'grid',
            albumViewMode: settings.albumViewMode === 'list' ? 'list' : 'grid',
            playlistViewMode: settings.playlistViewMode === 'list' ? 'list' : 'grid',
            folderSourceViewMode: settings.folderSourceViewMode === 'list' ? 'list' : 'grid',
            splitAlbumsByArtist: this.getBoolean(settings, 'splitAlbumsByArtist', false),
            showTrackCovers: this.getBoolean(settings, 'showTrackCovers', true),
            autoFetchMissingTrackCovers: this.getBoolean(settings, 'autoFetchMissingTrackCovers', false),
            gaplessPlayback: this.getBoolean(settings, 'gaplessPlayback', false),
            systemTray: this.getBoolean(settings, 'systemTray', true),
            trayCloseBehavior: this.getString(settings, 'trayCloseBehavior', 'exit'),
            trayStartMinimized: this.getBoolean(settings, 'trayStartMinimized', false),
            networkDriveEnabled: this.getBoolean(settings, 'networkDriveEnabled', false),
            lyricsDirectory: this.getString(settings, 'lyricsDirectory', '')
        };
    }

    getSyncEvents(initialValues: SettingsInitialValues): SettingsSyncEvents {
        return {
            desktopLyricsEnabled: initialValues.desktopLyrics,
            statisticsEnabled: initialValues.statistics,
            recentPlayEnabled: initialValues.recentPlay,
            artistsPageEnabled: initialValues.artistsPage,
            creatorsPageEnabled: initialValues.creatorsPage,
            albumsPageEnabled: initialValues.albumsPage,
            gaplessPlaybackEnabled: initialValues.gaplessPlayback,
            networkDriveEnabled: initialValues.networkDriveEnabled
        };
    }

    private getBoolean(settings: MusicBoxSettings, key: string, defaultValue: boolean): boolean {
        return typeof settings[key] === 'boolean' ? settings[key] as boolean : defaultValue;
    }

    private getString(settings: MusicBoxSettings, key: string, defaultValue: string): string {
        return typeof settings[key] === 'string' ? settings[key] as string : defaultValue;
    }

    private getPlaylistInfoAlignment(settings: MusicBoxSettings): PlaylistInfoAlignment {
        const alignment = settings.playlistInfoAlignment;
        return alignment === 'center' || alignment === 'right' ? alignment : 'left';
    }
}

export const settingsStore = new SettingsStore();
