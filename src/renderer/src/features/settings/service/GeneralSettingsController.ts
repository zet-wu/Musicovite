import {getLocaleState, setLocalePreference, t, type LocalePreference} from '@/shared/i18n';

import {showToast} from "@utils/index.js";
import {displayModeSettingsController} from "./DisplayModeSettingsController";
import {appModalService} from "@/features/appShell/service";
import {settingsPanelVisibilityService} from "./SettingsPanelVisibilityService";
import type {SettingValue} from "./SettingsStore";
import type {SettingsListenerScope} from "./SettingsListenerScope";
import type {PlaylistInfoAlignment} from "@api/types/settings";
import {playlistAutoCoverPreferenceService} from './PlaylistAutoCoverPreferenceService';

export interface GeneralSettingsElements {
    navButtons: Iterable<HTMLElement>;
    closeButton: HTMLElement | null;
    languageSelect: HTMLSelectElement | null;
    autoplayToggle: HTMLInputElement | null;
    rememberPositionToggle: HTMLInputElement | null;
    playlistInfoAlignmentSelect: HTMLSelectElement | null;
    desktopLyricsToggle: HTMLInputElement | null;
    statisticsToggle: HTMLInputElement | null;
    recentPlayToggle: HTMLInputElement | null;
    artistsPageToggle: HTMLInputElement | null;
    creatorsPageToggle: HTMLInputElement | null;
    albumsPageToggle: HTMLInputElement | null;
    splitAlbumsByArtistToggle: HTMLInputElement | null;
    showTrackCoversToggle: HTMLInputElement | null;
    autoFetchMissingTrackCoversToggle: HTMLInputElement | null;
    autoPlaylistCoverToggle: HTMLInputElement | null;
    gaplessPlaybackToggle: HTMLInputElement | null;
    networkDriveToggle: HTMLInputElement | null;
    networkDriveConfig: HTMLElement | null;
    checkUpdatesButton: HTMLElement | null;
    addNetworkDriveButton: HTMLElement | null;
}

interface GeneralSettingsCallbacks {
    hide: () => void;
    switchToSection: (sectionName: string) => void;
    updateSetting: (key: string, value: SettingValue) => void;
    emit: (eventName: string, ...args: unknown[]) => void;
}

class GeneralSettingsController {
    initialize(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        this.bindShellEvents(elements, callbacks, scope);
        this.bindSimpleSettings(elements, callbacks, scope);
        this.bindFeatureToggles(elements, callbacks, scope);
    }

    private bindShellEvents(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        Array.from(elements.navButtons).forEach((button) => {
            scope.listen(button, 'click', (event: Event) => {
                const section = (event.currentTarget as HTMLElement).dataset.section || 'appearance';
                callbacks.switchToSection(section);
            });
        });

        scope.listen(elements.closeButton, 'click', callbacks.hide);

        scope.listen(elements.checkUpdatesButton, 'click', () => {
            callbacks.emit('checkUpdates');
        });
    }

    private bindSimpleSettings(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        scope.listen(elements.languageSelect, 'change', async () => {
            const select = elements.languageSelect;
            if (!select) return;
            select.disabled = true;
            try { await setLocalePreference(select.value as LocalePreference); }
            catch (error) {
                console.error('❌ 语言设置保存失败:', error);
                showToast(t('settings:languageSaveFailed'), 'error');
            } finally {
                select.value = getLocaleState().preference;
                select.disabled = false;
            }
        });

        this.bindCheckedSetting(elements.autoplayToggle, 'autoplay', callbacks, scope);
        this.bindCheckedSetting(elements.rememberPositionToggle, 'rememberPosition', callbacks, scope);
        scope.listen(elements.playlistInfoAlignmentSelect, 'change', () => {
            const selectedValue = elements.playlistInfoAlignmentSelect?.value;
            const alignment: PlaylistInfoAlignment = selectedValue === 'center' || selectedValue === 'right'
                ? selectedValue
                : 'left';
            callbacks.updateSetting('playlistInfoAlignment', alignment);
            callbacks.emit('playlistInfoAlignmentChanged', alignment);
        });
    }

    private bindFeatureToggles(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        this.bindDesktopLyricsToggle(elements, callbacks, scope);
        this.bindCheckedSetting(elements.statisticsToggle, 'statistics', callbacks, scope, 'statisticsEnabled');
        this.bindCheckedSetting(elements.recentPlayToggle, 'recentPlay', callbacks, scope, 'recentPlayEnabled');
        this.bindCheckedSetting(elements.artistsPageToggle, 'artistsPage', callbacks, scope, 'artistsPageEnabled');
        this.bindCheckedSetting(elements.creatorsPageToggle, 'creatorsPage', callbacks, scope, 'creatorsPageEnabled');
        this.bindCheckedSetting(elements.albumsPageToggle, 'albumsPage', callbacks, scope, 'albumsPageEnabled');
        this.bindCheckedSetting(
            elements.splitAlbumsByArtistToggle,
            'splitAlbumsByArtist',
            callbacks,
            scope,
            'splitAlbumsByArtistChanged'
        );
        this.bindCheckedSetting(elements.showTrackCoversToggle, 'showTrackCovers', callbacks, scope, 'showTrackCoversEnabled');
        this.bindCheckedSetting(
            elements.autoFetchMissingTrackCoversToggle,
            'autoFetchMissingTrackCovers',
            callbacks,
            scope,
            'autoFetchMissingTrackCoversChanged'
        );
        scope.listen(elements.autoPlaylistCoverToggle, 'change', async () => {
            const toggle = elements.autoPlaylistCoverToggle;
            if (!toggle) return;
            const requestedValue = toggle.checked;
            toggle.disabled = true;
            try {
                const saved = await playlistAutoCoverPreferenceService.save(requestedValue);
                if (!saved) {
                    toggle.checked = !requestedValue;
                    showToast(t('messages:couldNotSaveAutomaticPlaylistArtworkSetting'), 'error');
                }
            } catch (error) {
                console.error('❌ GeneralSettingsController: 保存自动歌单封面设置失败', error);
                toggle.checked = !requestedValue;
                showToast(t('messages:couldNotSaveAutomaticPlaylistArtworkSetting'), 'error');
            } finally {
                toggle.disabled = false;
            }
        });
        this.bindCheckedSetting(elements.gaplessPlaybackToggle, 'gaplessPlayback', callbacks, scope, 'gaplessPlaybackEnabled');
        this.bindNetworkDriveToggle(elements, callbacks, scope);
        this.bindNetworkDriveModal(elements, scope);
    }

    private bindDesktopLyricsToggle(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        scope.listen(elements.desktopLyricsToggle, 'change', async () => {
            const enabled = Boolean(elements.desktopLyricsToggle?.checked);
            callbacks.updateSetting('desktopLyrics', enabled);
            callbacks.emit('desktopLyricsEnabled', enabled);

            if (!enabled) {
                await displayModeSettingsController.hideDesktopLyrics();
            }
        });
    }

    private bindNetworkDriveToggle(elements: GeneralSettingsElements, callbacks: GeneralSettingsCallbacks, scope: SettingsListenerScope): void {
        scope.listen(elements.networkDriveToggle, 'change', () => {
            const enabled = Boolean(elements.networkDriveToggle?.checked);
            callbacks.updateSetting('networkDriveEnabled', enabled);
            settingsPanelVisibilityService.toggleNetworkDriveConfig(elements.networkDriveConfig, enabled);
            callbacks.emit('networkDriveEnabled', enabled);
        });
    }

    private bindNetworkDriveModal(elements: GeneralSettingsElements, scope: SettingsListenerScope): void {
        scope.listen(elements.addNetworkDriveButton, 'click', () => {
            if (!appModalService.showNetworkDriveModal()) {
                showToast(t('messages:networkDrivesAreUnavailable'), 'error');
            }
        });
    }

    private bindCheckedSetting(
        element: HTMLInputElement | null,
        settingKey: string,
        callbacks: GeneralSettingsCallbacks,
        scope: SettingsListenerScope,
        eventName?: string
    ): void {
        if (!element) {
            return;
        }

        scope.listen(element, 'change', () => {
            const enabled = element.checked;
            callbacks.updateSetting(settingKey, enabled);

            if (eventName) {
                callbacks.emit(eventName, enabled);
            }
        });
    }
}

export const generalSettingsController = new GeneralSettingsController();
