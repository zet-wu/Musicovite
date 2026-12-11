import {bindLocalizedText, setLocalizedText, t} from '@/shared/i18n';

/**
 * 菜单组件
 */

import {Component} from "@ui/base/Component";
import type {Playlist, Track, VocalTypeOverride} from "@api/types/library";

export interface ContextMenuDisplayOptions {
    collectionActionsOnly?: boolean;
    playlist?: Playlist;
    sourceTracks?: Track[];
}

class ContextMenu extends Component {
    declare element: HTMLElement;
    private isVisible: boolean;
    private currentTrack: Track | null;
    private currentIndex: number;
    private selectedTrackItems: Track[];
    private currentPlaylist: Playlist | null;
    private sourceTracks: Track[];
    private listenersSetup: boolean;
    private menu!: HTMLElement;
    private playItem!: HTMLElement;
    private playNextItem!: HTMLElement;
    private playNextLabel!: HTMLElement;
    private addToPlaylistItem!: HTMLElement;
    private addToPlaylistLabel!: HTMLElement;
    private addToCustomPlaylistItem!: HTMLElement;
    private addToCustomPlaylistLabel!: HTMLElement;
    private selectLyricsItem!: HTMLElement;
    private vocalDivider!: HTMLElement | null;
    private markVocalItem!: HTMLElement | null;
    private markInstrumentalItem!: HTMLElement | null;
    private clearVocalOverrideItem!: HTMLElement | null;
    private editInfoItem!: HTMLElement;
    private deleteItem!: HTMLElement;
    private batchDeleteItem!: HTMLElement;
    private batchDeleteLabel!: HTMLElement;
    private detailsDivider!: HTMLElement;
    private editInfoLabel!: HTMLElement;
    private deleteLabel!: HTMLElement;

    constructor(element: HTMLElement | null) {
        super(element);
        this.element = element as HTMLElement;
        this.isVisible = false;
        this.currentTrack = null;
        this.currentIndex = -1;
        this.selectedTrackItems = [];
        this.currentPlaylist = null;
        this.sourceTracks = [];
        this.listenersSetup = false;
    }

    show(
        x: number,
        y: number,
        track: Track | null,
        index: number,
        selectedTracks: Set<number> | null = null,
        selectedTrackItems: Track[] = track ? [track] : [],
        options: ContextMenuDisplayOptions = {}
    ): void {
        if (!this.listenersSetup) {
            this.setupElements();
            this.setupEventListeners();
            this.listenersSetup = true;
        }

        this.currentTrack = track;
        this.currentIndex = index;
        this.selectedTrackItems = [...selectedTrackItems];
        this.currentPlaylist = options.playlist || null;
        this.sourceTracks = [...(options.sourceTracks || selectedTrackItems)];
        this.isVisible = true;

        // 多选模式：隐藏单曲操作，显示批量删除
        const isMulti = selectedTracks && selectedTracks.size > 1;
        const collectionActionsOnly = options.collectionActionsOnly === true;
        const hasCollectionTracks = this.selectedTrackItems.length > 0;
        const isPlaylistCollection = Boolean(this.currentPlaylist);
        const showVocalOverrideActions = !collectionActionsOnly && !isPlaylistCollection && hasCollectionTracks;
        const hasAnyOverride = this.selectedTrackItems.some(item => Boolean(item?.vocalTypeOverride));

        this.playItem.style.display = isMulti || collectionActionsOnly ? 'none' : '';
        this.playNextItem.style.display = collectionActionsOnly && !hasCollectionTracks ? 'none' : '';
        this.addToPlaylistItem.style.display = collectionActionsOnly && !hasCollectionTracks ? 'none' : '';
        this.addToCustomPlaylistItem.style.display = collectionActionsOnly && !hasCollectionTracks ? 'none' : '';
        this.selectLyricsItem.style.display = isMulti || collectionActionsOnly || !track ? 'none' : '';

        if (this.vocalDivider) this.vocalDivider.style.display = showVocalOverrideActions ? '' : 'none';
        if (this.markVocalItem) this.markVocalItem.style.display = showVocalOverrideActions ? '' : 'none';
        if (this.markInstrumentalItem) this.markInstrumentalItem.style.display = showVocalOverrideActions ? '' : 'none';
        if (this.clearVocalOverrideItem) {
            this.clearVocalOverrideItem.style.display = showVocalOverrideActions && hasAnyOverride ? '' : 'none';
        }

        this.editInfoItem.style.display = isPlaylistCollection || (!isMulti && !collectionActionsOnly) ? '' : 'none';
        this.deleteItem.style.display = isPlaylistCollection || (!isMulti && !collectionActionsOnly) ? '' : 'none';
        this.batchDeleteItem.style.display = isMulti && !collectionActionsOnly ? '' : 'none';
        this.detailsDivider.style.display = isPlaylistCollection || !collectionActionsOnly ? '' : 'none';
        bindLocalizedText(this.editInfoLabel, () => isPlaylistCollection ? t('messages:editPlaylistInformation') : t('app:editTrackInformation'), 'textContent');
        bindLocalizedText(this.deleteLabel, () => isPlaylistCollection ? t('messages:deletePlaylist') : t('app:delete'), 'textContent');
        this.deleteItem.classList.toggle('danger', isPlaylistCollection);
        if (isMulti) {
            setLocalizedText(this.batchDeleteLabel, 'dynamic:deleteSelectedTracks', {count: selectedTracks.size}, 'textContent');
        }
        const selectionCount = this.selectedTrackItems.length;
        bindLocalizedText(this.playNextLabel, () => selectionCount > 1 ? t('dynamic:playNextTracks', {count: selectionCount}) : t('app:playNext'), 'textContent');
        bindLocalizedText(this.addToPlaylistLabel, () => selectionCount > 1
            ? t('dynamic:addTracksToQueue', {count: selectionCount})
            : t('app:addToQueue'), 'textContent');
        bindLocalizedText(this.addToCustomPlaylistLabel, () => selectionCount > 1
            ? t('dynamic:addTracksToPlaylist', {count: selectionCount})
            : t('app:addToPlaylist'), 'textContent');

        // 菜单位置
        this.menu.style.left = `${x}px`;
        this.menu.style.top = `${y}px`;
        this.menu.style.display = 'block';

        // 若菜单离开屏幕，则调整位置
        const rect = this.menu.getBoundingClientRect();
        const windowWidth = window.innerWidth;
        const windowHeight = window.innerHeight;

        if (rect.right > windowWidth) {
            this.menu.style.left = `${windowWidth - rect.width - 10}px`;
        }
        if (rect.bottom > windowHeight) {
            this.menu.style.top = `${windowHeight - rect.height - 10}px`;
        }
    }

    hide(): void {
        this.isVisible = false;
        this.menu.style.display = 'none';
        this.currentTrack = null;
        this.currentIndex = -1;
        this.selectedTrackItems = [];
        this.currentPlaylist = null;
        this.sourceTracks = [];
    }

    destroy(): void {
        this.listenersSetup = false;
        super.destroy();
    }

    setupElements(): void {
        this.menu = this.element;
        this.playItem = this.element.querySelector('#context-play') as HTMLElement;
        this.playNextItem = this.element.querySelector('#context-play-next') as HTMLElement;
        this.playNextLabel = this.element.querySelector('#context-play-next-label') as HTMLElement;
        this.addToPlaylistItem = this.element.querySelector('#context-add-to-playlist') as HTMLElement;
        this.addToPlaylistLabel = this.element.querySelector('#context-add-to-playlist-label') as HTMLElement;
        this.addToCustomPlaylistItem = this.element.querySelector('#context-add-to-custom-playlist') as HTMLElement;
        this.addToCustomPlaylistLabel = this.element.querySelector(
            '#context-add-to-custom-playlist-label'
        ) as HTMLElement;
        this.selectLyricsItem = this.element.querySelector('#context-select-lyrics') as HTMLElement;
        this.vocalDivider = this.element.querySelector('#context-vocal-divider') as HTMLElement | null;
        this.markVocalItem = this.element.querySelector('#context-mark-vocal') as HTMLElement | null;
        this.markInstrumentalItem = this.element.querySelector('#context-mark-instrumental') as HTMLElement | null;
        this.clearVocalOverrideItem = this.element.querySelector('#context-clear-vocal-override') as HTMLElement | null;
        this.editInfoItem = this.element.querySelector('#context-edit-info') as HTMLElement;
        this.deleteItem = this.element.querySelector('#context-delete') as HTMLElement;
        this.batchDeleteItem = this.element.querySelector('#context-batch-delete') as HTMLElement;
        this.batchDeleteLabel = this.element.querySelector('#context-batch-delete-label') as HTMLElement;
        const dividers = this.element.querySelectorAll('.context-menu-divider');
        this.detailsDivider = (dividers[dividers.length - 1] || this.element.querySelector('.context-menu-divider')) as HTMLElement;
        this.editInfoLabel = this.editInfoItem.querySelector('span') as HTMLElement;
        this.deleteLabel = this.deleteItem.querySelector('span') as HTMLElement;
    }

    private emitVocalTypeOverride(override: VocalTypeOverride | null): void {
        const tracks = this.selectedTrackItems.length > 0
            ? [...this.selectedTrackItems]
            : (this.currentTrack ? [this.currentTrack] : []);
        if (tracks.length > 0) {
            this.emit('setVocalTypeOverride', {tracks, override});
        }
        this.hide();
    }

    setupEventListeners(): void {
        this.addEventListenerManaged(this.playItem, 'click', () => {
            this.emit('play', {track: this.currentTrack, index: this.currentIndex, tracks: this.sourceTracks});
            this.hide();
        });

        this.addEventListenerManaged(this.addToPlaylistItem, 'click', () => {
            this.emit('addToPlaylist', {
                track: this.currentTrack,
                tracks: this.selectedTrackItems,
                index: this.currentIndex
            });
            this.hide();
        });

        this.addEventListenerManaged(this.playNextItem, 'click', () => {
            this.emit('playNext', {
                track: this.currentTrack,
                tracks: this.selectedTrackItems,
                index: this.currentIndex
            });
            this.hide();
        });

        this.addEventListenerManaged(this.addToCustomPlaylistItem, 'click', () => {
            this.emit('addToCustomPlaylist', {
                track: this.currentTrack,
                tracks: this.selectedTrackItems,
                index: this.currentIndex
            });
            this.hide();
        });

        this.addEventListenerManaged(this.selectLyricsItem, 'click', () => {
            this.emit('selectLyrics', {track: this.currentTrack, index: this.currentIndex});
            this.hide();
        });

        if (this.markVocalItem) {
            this.addEventListenerManaged(this.markVocalItem, 'click', () => {
                this.emitVocalTypeOverride('vocal');
            });
        }

        if (this.markInstrumentalItem) {
            this.addEventListenerManaged(this.markInstrumentalItem, 'click', () => {
                this.emitVocalTypeOverride('instrumental');
            });
        }

        if (this.clearVocalOverrideItem) {
            this.addEventListenerManaged(this.clearVocalOverrideItem, 'click', () => {
                this.emitVocalTypeOverride(null);
            });
        }

        this.addEventListenerManaged(this.editInfoItem, 'click', () => {
            if (this.currentPlaylist) {
                this.emit('editPlaylist', this.currentPlaylist);
            } else {
                this.emit('editInfo', {track: this.currentTrack, index: this.currentIndex});
            }
            this.hide();
        });

        this.addEventListenerManaged(this.deleteItem, 'click', () => {
            if (this.currentPlaylist) {
                this.emit('deletePlaylist', this.currentPlaylist);
            } else {
                this.emit('delete', {track: this.currentTrack, index: this.currentIndex});
            }
            this.hide();
        });

        this.addEventListenerManaged(this.batchDeleteItem, 'click', () => {
            this.emit('batchDelete', {
                selectedTracks: this.selectedTrackItems,
                track: this.currentTrack,
                index: this.currentIndex
            });
            this.hide();
        });

        // 点击其他区域
        this.addEventListenerManaged(document, 'click', (e: Event) => {
            if (this.isVisible && e.target instanceof Node && !this.menu.contains(e.target)) {
                this.hide();
            }
        });

        // ESC
        this.addEventListenerManaged(document, 'keydown', (e: Event) => {
            const event = e as KeyboardEvent;
            if (event.key === 'Escape' && this.isVisible) {
                this.hide();
            }
        });
    }
}

export { ContextMenu };
