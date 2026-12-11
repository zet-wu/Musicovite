import {th, htmlT, t} from '@/shared/i18n';

/**
 * 制作人页组件（作曲、作词、编曲、混音）
 * 复用星河页面视觉与布局，在搜索框右侧提供多选角色筛选弹层
 */

import {Component} from '@ui/base/Component';
import {
    ALL_CREDIT_ROLES,
    libraryPageDataService,
    type ArtistSortKey,
    type CoverLookupResult as CoverResult,
    type LibraryCreatorInfo as CreatorInfo,
    type SortDirection
} from '@/features/library/service/LibraryPageDataService';
import {
    artistViewModePreferenceService,
    trackCoverNetworkPreferenceService
} from '@/features/settings/service';
import {TrackCollectionDetail} from '@ui/components/TrackCollectionDetail';
import {
    AdaptiveCollectionSurface,
    applyCollectionSearch,
    MasterDetailViewHost,
    type CollectionLayout
} from '@ui/collections';
import type {Unsubscribe} from '@api/types/common';
import type {CreditRole, Track} from '@api/types/library';
import type {ArtistViewMode} from '@api/types/settings';
import {MainContentScrollCoordinator} from '@/app/runtime/MainContentScrollCoordinator';

type CreatorViewSize = 's' | 'm' | 'l';

const CREATOR_COVER_SIZES: Record<CreatorViewSize, number> = {
    s: 110,
    m: 150,
    l: 200
};

function getRoleLabel(role: CreditRole): string {
    switch (role) {
        case 'composer':
            return t('messages:roleComposer');
        case 'lyricist':
            return t('messages:roleLyricist');
        case 'arranger':
            return t('messages:roleArranger');
        case 'mixer':
            return t('messages:roleMixer');
    }
}

function getRoleI18nKey(role: CreditRole): string {
    switch (role) {
        case 'composer':
            return 'messages:roleComposer';
        case 'lyricist':
            return 'messages:roleLyricist';
        case 'arranger':
            return 'messages:roleArranger';
        case 'mixer':
            return 'messages:roleMixer';
    }
}

class CreatorsPage extends Component {
    private container: HTMLElement;
    private readonly listRoot: HTMLElement;
    private readonly detailRoot: HTMLElement;
    private readonly scroll: MainContentScrollCoordinator;
    private tracks: Track[] = [];
    private creators: CreatorInfo[] = [];
    private filteredCreators: CreatorInfo[] = [];
    private selectedCreator: CreatorInfo | null = null;
    private selectedRoles: CreditRole[] = [...ALL_CREDIT_ROLES];
    private rolePopoverOpen = false;
    private viewMode: ArtistViewMode;
    private viewSize: CreatorViewSize = 'm';
    private sortBy: ArtistSortKey = 'name';
    private sortDirection: SortDirection = 'asc';
    private searchQuery = '';
    private listenersSetup = false;
    private readonly _coverFailures = new Set<string>();
    private readonly _coverLoading = new Set<string>();
    private _coverFetchingInProgress = false;
    private coverGeneration = 0;
    private coverPreferenceUnsubscribe: Unsubscribe | null = null;
    private isVisible = false;
    private renderDirty = true;
    private listRenderDirty = true;
    private readonly masterDetailHost: MasterDetailViewHost;
    private readonly creatorSurface: AdaptiveCollectionSurface<CreatorInfo>;
    private readonly trackCollectionDetail: TrackCollectionDetail;

    constructor(container: string | Element | null, scroll: MainContentScrollCoordinator) {
        super(container);
        const pageRoot = this.element as HTMLElement;
        this.scroll = scroll;
        this.masterDetailHost = new MasterDetailViewHost(pageRoot, scroll, {
            listLocationKey: 'creators/list',
            detailLocationKey: identity => `creators/detail/${encodeURIComponent(identity)}`
        });
        this.listRoot = this.masterDetailHost.listRoot;
        this.listRoot.classList.add('artists-list-root', 'creators-list-root');
        this.detailRoot = this.masterDetailHost.detailRoot;
        this.detailRoot.classList.add('artists-detail-root', 'creators-detail-root');
        this.container = this.listRoot;
        this.viewMode = artistViewModePreferenceService.getMode();

        this.setupCreatorListEventDelegation();
        this.setupDocumentCloseHandler();

        this.creatorSurface = new AdaptiveCollectionSurface<CreatorInfo>({
            getKey: creator => creator.name,
            renderItem: creator => this.renderCreatorItem(creator)
        }, {
            onRenderedRangeChange: keys => {
                const visibleCreators = keys
                    .map(key => this.findCreatorByKey(String(key)))
                    .filter((creator): creator is CreatorInfo => creator !== null);
                this._startCoverFetching(visibleCreators);
            },
            restoreScrollOffset: scrollTop => this.masterDetailHost.restoreListOffset(scrollTop)
        });
        this.masterDetailHost.attachSurface(this.creatorSurface);

        this.trackCollectionDetail = new TrackCollectionDetail(this.detailRoot, {
            onBack: () => void this.closeCreatorDetail(),
            onTrackPlayed: (track, index, tracks) => {
                this.emit('trackPlayed', track, index, tracks);
            },
            onPlayAll: (tracks) => {
                this.emit('playAllTracks', tracks);
            },
            onAppendAll: (tracks) => {
                this.emit('appendAllTracks', tracks);
            },
            onTrackRightClick: (track, index, x, y, selectedTracks, selectedTrackItems) => {
                this.emit(
                    'trackRightClick',
                    track,
                    index,
                    x,
                    y,
                    selectedTracks,
                    selectedTrackItems,
                    this.selectedCreator?.tracks || []
                );
            }
        }, {
            observeNetworkPreference: false,
            scroll: this.scroll,
            scrollKey: 'creators-detail'
        });

        this.coverPreferenceUnsubscribe = trackCoverNetworkPreferenceService.onChanged((enabled) => {
            this.coverGeneration++;
            this._coverFetchingInProgress = false;
            this._coverLoading.clear();
            this._coverFailures.clear();
            this.renderDirty = true;
            if (this.selectedCreator) this.listRenderDirty = true;
            if (!enabled) {
                const selectedName = this.selectedCreator?.name;
                this.processCreators();
                this.selectedCreator = selectedName !== undefined
                    ? this.creators.find(c => c.name === selectedName) || null
                    : null;
                if (this.isVisible) this.render();
            } else if (this.isVisible) {
                if (this.selectedCreator) {
                    this.render();
                } else {
                    this._startCoverFetching();
                }
            }
        });
    }

    isDetailActive(): boolean {
        return this.isVisible && this.selectedCreator !== null;
    }

    setSearchFilter(query: string): void {
        if (this.selectedCreator) {
            this.trackCollectionDetail.setSearchQuery(query);
        }
    }

    async show(): Promise<void> {
        const viewGeneration = ++this.coverGeneration;
        if (!this.listenersSetup) {
            this.setupElements();
            this.setupAPIListeners();
            this.listenersSetup = true;
        }
        if (this.element instanceof HTMLElement) {
            this.element.style.display = 'block';
        }
        this.isVisible = true;
        await this.masterDetailHost.resume();
        if (!this.selectedCreator && this.masterDetailHost.getLocation().kind === 'detail') {
            await this.masterDetailHost.returnToList();
        }

        if (this.tracks.length === 0) {
            const pageData = await libraryPageDataService.getCreators(this.selectedRoles);
            if (!this.isVisible || viewGeneration !== this.coverGeneration) return;
            this.tracks = pageData.tracks;
            this.creators = pageData.creators;
            libraryPageDataService.sortCreators(this.creators, this.sortBy, this.sortDirection);
            this.applySearchFilter(false);
            this.renderDirty = true;
        }

        if (this.renderDirty || !this.listRoot.firstElementChild) {
            this.render();
        }
    }

    hide(): void {
        this.coverGeneration++;
        this.isVisible = false;
        this.rolePopoverOpen = false;
        this.masterDetailHost.suspend();
        this.trackCollectionDetail.hide();
        this.selectedCreator = null;
        if (this.element instanceof HTMLElement) {
            this.element.style.display = 'none';
        }
    }

    destroy(): void {
        this.masterDetailHost.destroy();
        this.trackCollectionDetail.destroy();
        this.tracks.length = 0;
        this.creators.length = 0;
        this.filteredCreators.length = 0;
        this.selectedCreator = null;
        this.listenersSetup = false;
        this._coverFailures.clear();
        this._coverLoading.clear();
        this._coverFetchingInProgress = false;
        this.coverPreferenceUnsubscribe?.();
        this.coverPreferenceUnsubscribe = null;
        super.destroy();
    }

    setupElements(): void {
        this.container = this.listRoot;
    }

    setupAPIListeners(): void {
        this.addAPIEventListenerManaged('libraryUpdated', (tracks: Track[]) => {
            const selectedName = this.selectedCreator?.name;
            this.tracks = tracks;
            this.processCreators();
            this.selectedCreator = selectedName !== undefined
                ? this.creators.find(c => c.name === selectedName) || null
                : null;
            this.renderDirty = true;
            if (this.selectedCreator) this.listRenderDirty = true;
            if (this.isVisible) this.render();
        });
    }

    private setupDocumentCloseHandler(): void {
        this.addEventListenerManaged(document, 'click', (event: Event) => {
            if (!this.rolePopoverOpen) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('.creator-role-filter-wrap')) return;
            this.rolePopoverOpen = false;
            this.syncRolePopoverDom();
        });
    }

    private setupCreatorListEventDelegation(): void {
        this.addEventListenerManaged(this.listRoot, 'click', (event: Event) => {
            const target = event.target instanceof Element ? event.target : null;
            const item = target?.closest<HTMLElement>('.artist-library-item');
            const creator = this.findCreatorByKey(item?.dataset.artist);
            if (!creator || !item) return;
            this.showCreatorDetail(creator);
        });

        this.addEventListenerManaged(this.listRoot, 'contextmenu', (event: Event) => {
            const mouseEvent = event as MouseEvent;
            const target = event.target instanceof Element ? event.target : null;
            const item = target?.closest<HTMLElement>('.artist-library-item');
            const creator = this.findCreatorByKey(item?.dataset.artist);
            if (!creator || !item) return;
            mouseEvent.preventDefault();
            if (creator.tracks.length > 0) {
                this.emit('collectionRightClick', creator.tracks, mouseEvent.clientX, mouseEvent.clientY);
            }
        });
    }

    private findCreatorByKey(key: string | undefined): CreatorInfo | null {
        if (key === undefined) return null;
        return this.filteredCreators.find(creator => creator.name === key) || null;
    }

    processCreators(): void {
        this.creators = libraryPageDataService.buildCreators(this.tracks, this.selectedRoles);
        libraryPageDataService.sortCreators(this.creators, this.sortBy, this.sortDirection);
        this.applySearchFilter(false);
    }

    render(): void {
        if (!this.container) return;
        if (this.selectedCreator) {
            this.renderCreatorDetail();
        } else {
            this.renderCreatorsList();
        }
        this.renderDirty = false;
    }

    private isFilteredByRole(): boolean {
        return this.selectedRoles.length < ALL_CREDIT_ROLES.length;
    }

    renderCreatorsList(): void {
        this.container = this.listRoot;
        this.listRoot.style.display = 'block';
        this.detailRoot.style.display = 'none';
        this.trackCollectionDetail.hide();
        const coverSize = CREATOR_COVER_SIZES[this.viewSize];
        const roleFiltered = this.isFilteredByRole();
        const roleBadge = roleFiltered
            ? `<span class="filter-count-badge">${this.selectedRoles.length}/${ALL_CREDIT_ROLES.length}</span>`
            : '';

        this.container.innerHTML = `
            <div class="page-content artists-page creators-page modern-artists albumsx artistsx page">
                <div class="albumsx-toolbar">
                    <div class="left cluster">
                        <div class="title">
                            <span class="disc" aria-hidden>🎼</span>
                            <span data-i18n="app:creators">${th('app:creators')}</span>
                            <em class="muted">${htmlT('common:creators', {count: this.creators.length})}</em>
                        </div>
                        <div class="segmented" role="tablist" aria-label="${th('audit:avatarSize')}" data-i18n-aria-label="audit:avatarSize">
                            <button class="seg-btn ${this.viewSize === 's' ? 'active' : ''}" data-size="s" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:small">${th('messages:small')}</button>
                            <button class="seg-btn ${this.viewSize === 'm' ? 'active' : ''}" data-size="m" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:medium">${th('messages:medium')}</button>
                            <button class="seg-btn ${this.viewSize === 'l' ? 'active' : ''}" data-size="l" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:large">${th('messages:large')}</button>
                        </div>
                    </div>
                    <div class="right cluster">
                        <div class="select">
                            <select id="creator-sort" aria-label="${th('audit:artistSortField')}" data-i18n-aria-label="audit:artistSortField">
                                <option value="name" ${this.sortBy === 'name' ? 'selected' : ''} data-i18n="messages:byCreatorName">${th('messages:byCreatorName')}</option>
                                <option value="tracks" ${this.sortBy === 'tracks' ? 'selected' : ''} data-i18n="messages:byTrackCount">${th('messages:byTrackCount')}</option>
                            </select>
                        </div>
                        <button class="sort-direction-btn" id="creator-sort-direction" type="button"
                                title="${th('common:sortToggle')}" data-i18n-title="common:sortToggle"
                                aria-label="${th('common:sortToggle')}" data-i18n-aria-label="common:sortToggle">
                            ${this.sortDirection === 'asc' ? '↑' : '↓'}
                        </button>
                        <div class="search-inline">
                            <input type="text" id="creator-search" value="${this.escapeHtml(this.searchQuery)}" placeholder="${th('messages:searchCreators')}" data-i18n-placeholder="messages:searchCreators">
                        </div>
                        <div class="creator-role-filter-wrap">
                            <button class="creator-role-filter-btn ${roleFiltered ? 'active' : ''}" id="creator-role-filter-btn" type="button"
                                    aria-expanded="${this.rolePopoverOpen ? 'true' : 'false'}"
                                    title="${th('messages:filterCreatorRoles')}" data-i18n-title="messages:filterCreatorRoles">
                                <svg class="icon" viewBox="0 0 24 24" width="15" height="15">
                                    <path d="M10,18H14V16H10V18M3,6V8H21V6H3M6,13H18V11H6V13Z"/>
                                </svg>
                                <span data-i18n="messages:creatorRoles">${th('messages:creatorRoles')}</span>
                                ${roleBadge}
                            </button>
                            <div class="creator-role-popover m3-popover" id="creator-role-filter-popover" ${this.rolePopoverOpen ? '' : 'hidden'}>
                                <div class="m3-popover-header">
                                    <span class="m3-popover-title" data-i18n="messages:filterCreatorRoles">${th('messages:filterCreatorRoles')}</span>
                                    <button type="button" class="m3-text-btn" id="creator-role-reset" data-i18n="messages:selectAll">${th('messages:selectAll')}</button>
                                </div>
                                <div class="m3-popover-list">
                                    ${ALL_CREDIT_ROLES.map(role => {
                                        const checked = this.selectedRoles.includes(role);
                                        return `
                                            <label class="m3-popover-check-item ${checked ? 'is-checked' : ''}">
                                                <input type="checkbox" class="m3-checkbox-native" value="${role}" ${checked ? 'checked' : ''}>
                                                <span class="m3-checkbox-box" aria-hidden="true">
                                                    <svg class="m3-check-icon" viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
                                                </span>
                                                <span class="m3-check-label" data-i18n="${getRoleI18nKey(role)}">${th(getRoleI18nKey(role) as any)}</span>
                                            </label>
                                        `;
                                    }).join('')}
                                </div>
                            </div>
                        </div>
                        <div class="segmented" role="tablist" aria-label="${th('audit:viewMode')}" data-i18n-aria-label="audit:viewMode">
                            <button class="seg-btn seg-icon-btn ${this.viewMode === 'grid' ? 'active' : ''}" data-view="grid" title="${th('messages:grid')}" data-i18n-title="messages:grid" aria-label="${th('messages:grid')}" data-i18n-aria-label="messages:grid"><svg class="seg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h8v8H3V3zm2 2v4h4V5H5zm8-2h8v8h-8V3zm2 2v4h4V5h-4zM3 13h8v8H3v-8zm2 2v4h4v-4H5zm8-2h8v8h-8v-8zm2 2v4h4v-4h-4z"/></svg></button>
                            <button class="seg-btn seg-icon-btn ${this.viewMode === 'list' ? 'active' : ''}" data-view="list" title="${th('messages:list')}" data-i18n-title="messages:list" aria-label="${th('messages:list')}" data-i18n-aria-label="messages:list"><svg class="seg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h2v2H3V5zm4 0h14v2H7V5zM3 11h2v2H3v-2zm4 0h14v2H7v-2zM3 17h2v2H3v-2zm4 0h14v2H7v-2z"/></svg></button>
                        </div>
                    </div>
                </div>

                ${this.creators.length > 0 ? `
                    <div class="artists-browser ${this.viewMode}-view" style="--cover:${coverSize}px;">
                        <div class="artist-surface-root"></div>
                        <div class="artists-no-results" hidden data-i18n="messages:noMatchingCreators">${th('messages:noMatchingCreators')}</div>
                    </div>
                ` : `
                    <div class="albumsx-empty">
                        <div class="icon">
                            <svg viewBox="0 0 24 24"><path d="M12,3V13.55C11.41,13.21 10.73,13 10,13A4,4 0 0,0 6,17A4,4 0 0,0 10,21A4,4 0 0,0 14,17V7H18V3H12Z"/></svg>
                        </div>
                        <h3 data-i18n="messages:noCreatorsYet">${th('messages:noCreatorsYet')}</h3>
                        <p data-i18n="messages:addMusicWithCreditsToDisplayCreatorsHere">${th('messages:addMusicWithCreditsToDisplayCreatorsHere')}</p>
                    </div>
                `}
            </div>
        `;

        this.setupEventListeners();
        this.updateCreatorSurface();
        this.listRenderDirty = false;
    }

    private syncRolePopoverDom(): void {
        const popover = this.listRoot.querySelector<HTMLElement>('#creator-role-filter-popover');
        const btn = this.listRoot.querySelector<HTMLButtonElement>('#creator-role-filter-btn');
        if (popover) popover.hidden = !this.rolePopoverOpen;
        if (btn) btn.setAttribute('aria-expanded', this.rolePopoverOpen ? 'true' : 'false');
    }

    setupEventListeners(): void {
        const searchInput = this.container.querySelector<HTMLInputElement>('#creator-search');
        searchInput?.addEventListener('input', (e: Event) => {
            this.searchQuery = (e.target as HTMLInputElement).value;
            this.applySearchFilter();
        });

        const sortSelect = this.container.querySelector<HTMLSelectElement>('#creator-sort');
        sortSelect?.addEventListener('change', () => {
            this.sortBy = sortSelect.value as ArtistSortKey;
            libraryPageDataService.sortCreators(this.creators, this.sortBy, this.sortDirection);
            this.applySearchFilter(false);
            this.renderCreatorsList();
        });

        this.container.querySelector('#creator-sort-direction')?.addEventListener('click', () => {
            this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
            libraryPageDataService.sortCreators(this.creators, this.sortBy, this.sortDirection);
            this.applySearchFilter(false);
            this.renderCreatorsList();
        });

        const roleBtn = this.container.querySelector<HTMLButtonElement>('#creator-role-filter-btn');
        roleBtn?.addEventListener('click', (e: Event) => {
            e.stopPropagation();
            this.rolePopoverOpen = !this.rolePopoverOpen;
            this.syncRolePopoverDom();
        });

        const rolePopover = this.container.querySelector<HTMLElement>('#creator-role-filter-popover');
        rolePopover?.addEventListener('click', (e: Event) => {
            e.stopPropagation();
        });

        rolePopover?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(checkbox => {
            checkbox.addEventListener('change', () => {
                const role = checkbox.value as CreditRole;
                if (checkbox.checked) {
                    if (!this.selectedRoles.includes(role)) {
                        this.selectedRoles = ALL_CREDIT_ROLES.filter(
                            r => r === role || this.selectedRoles.includes(r)
                        );
                    }
                } else {
                    if (this.selectedRoles.length <= 1) {
                        // 至少保留一个角色
                        checkbox.checked = true;
                        return;
                    }
                    this.selectedRoles = this.selectedRoles.filter(r => r !== role);
                }
                this.processCreators();
                this.renderCreatorsList();
            });
        });

        this.container.querySelector('#creator-role-reset')?.addEventListener('click', (e: Event) => {
            e.stopPropagation();
            this.selectedRoles = [...ALL_CREDIT_ROLES];
            this.processCreators();
            this.renderCreatorsList();
        });

        this.container.querySelectorAll<HTMLElement>('[data-size]').forEach(btn => {
            btn.addEventListener('click', () => {
                const size = btn.dataset.size;
                if ((size === 's' || size === 'm' || size === 'l') && size !== this.viewSize) {
                    this.viewSize = size;
                    this.renderCreatorsList();
                }
            });
        });

        this.container.querySelectorAll<HTMLElement>('[data-view]').forEach(btn => {
            btn.addEventListener('click', () => {
                const newMode = btn.dataset.view;
                if ((newMode === 'grid' || newMode === 'list') && newMode !== this.viewMode) {
                    this.viewMode = newMode;
                    artistViewModePreferenceService.setMode(newMode);
                    this.renderCreatorsList();
                }
            });
        });
    }

    private applySearchFilter(updateView = true): void {
        applyCollectionSearch({
            source: this.creators,
            query: this.searchQuery,
            getSearchableValues: creator => [creator.name],
            commit: results => {
                this.filteredCreators = results;
            },
            refresh: updateView ? {
                resetScroll: () => this.scroll.scrollToTop(),
                updateView: () => this.updateCreatorsDisplay()
            } : undefined
        });
    }

    private updateCreatorsDisplay(): void {
        const browser = this.listRoot.querySelector('.artists-browser');
        if (browser) {
            browser.className = `artists-browser ${this.viewMode}-view`;
            this.updateCreatorSurface();
        }
    }

    private updateCreatorSurface(): void {
        const surfaceRoot = this.listRoot.querySelector<HTMLElement>('.artist-surface-root');
        const noResults = this.listRoot.querySelector<HTMLElement>('.artists-no-results');
        const scrollElement = document.querySelector<HTMLElement>('.main-content');
        if (!surfaceRoot || !scrollElement) return;

        surfaceRoot.style.display = this.filteredCreators.length === 0 ? 'none' : 'block';
        if (noResults) {
            noResults.hidden = this.filteredCreators.length !== 0;
        }
        this.creatorSurface.mount(surfaceRoot, scrollElement);
        this.creatorSurface.update(this.filteredCreators, this.getCreatorCollectionLayout());
    }

    private getCreatorCollectionLayout(): CollectionLayout {
        const coverSize = CREATOR_COVER_SIZES[this.viewSize];
        if (this.viewMode === 'list') {
            return {
                mode: 'list',
                estimateRowSize: 82,
                overscan: 8
            };
        }
        const gridCellWidth = coverSize + 60;
        return {
            mode: 'grid',
            estimateRowSize: coverSize + 118,
            getColumnCount: width => Math.max(1, Math.floor((width + 20) / (gridCellWidth + 20))),
            overscan: 3
        };
    }

    private renderCreatorItem(creator: CreatorInfo): string {
        const cover = creator.cover || 'assets/images/default-cover.svg';
        const rolesText = creator.roles.map(getRoleLabel).join(' · ');
        const roleBadgesHtml = creator.roles
            .map(role => `<span class="creator-role-badge">${this.escapeHtml(getRoleLabel(role))}</span>`)
            .join('');
        return `
            <div class="artist-library-item" data-artist="${this.escapeHtml(creator.name)}" tabindex="0">
                <div class="artist-avatar">
                    <img src="${cover}" alt="${this.escapeHtml(creator.name)}" loading="lazy">
                </div>
                <div class="artist-library-info">
                    <div class="artist-library-name" title="${this.escapeHtml(creator.name)}">${this.escapeHtml(creator.name)}</div>
                    <div class="creator-role-badges" title="${this.escapeHtml(rolesText)}">${roleBadgesHtml}</div>
                    <div class="artist-library-stats">
                        ${htmlT('common:tracks', {count: creator.tracks.length})} · ${htmlT('dynamic:albumCount', {count: creator.albums.size})}
                        ${this.viewMode === 'list' ? ` · ${this.formatDuration(creator.totalDuration)}` : ''}
                    </div>
                </div>
            </div>
        `;
    }

    private renderCreatorDetail(): void {
        if (!this.selectedCreator) return;
        const creator = this.selectedCreator;
        const activeRoleLabels = this.selectedRoles
            .filter(r => creator.roles.includes(r))
            .map(getRoleLabel)
            .join(' · ');
        this.container = this.detailRoot;
        this.trackCollectionDetail.show({
            identity: `${creator.name}::${this.selectedRoles.join(',')}`,
            get title() { return creator.name; },
            get description() { return activeRoleLabels || t('messages:creatorTracks'); },
            cover: creator.cover,
            get backLabel() { return t('messages:backToCreators'); },
            get metadata() { return [t('dynamic:albumCount', {count: creator.albums.size})]; },
            tracks: [...creator.tracks],
            coverArtist: creator.name,
            coverAlbum: ''
        });
    }

    showCreatorDetail(creator: CreatorInfo): void {
        this.rolePopoverOpen = false;
        this.masterDetailHost.enterDetail(creator.name);
        this.selectedCreator = creator;
        this.render();
    }

    private async closeCreatorDetail(): Promise<void> {
        this.selectedCreator = null;
        this.trackCollectionDetail.hide();
        if (this.listRenderDirty || !this.listRoot.firstElementChild) {
            this.renderCreatorsList();
        }
        this.container = this.listRoot;
        await this.masterDetailHost.returnToList();
    }

    private async _fetchCreatorCover(creator: CreatorInfo): Promise<void> {
        const generation = this.coverGeneration;
        try {
            const name = String(creator.name || '').trim();
            if (!name || this._coverFailures.has(name) || this._coverLoading.has(name)) {
                return;
            }
            this._coverLoading.add(name);
            const result = await libraryPageDataService.findCollectionCover(
                creator.tracks,
                name,
                '',
                trackCoverNetworkPreferenceService.isEnabled()
            ) as CoverResult;
            if (generation === this.coverGeneration && result?.success && result.imageUrl) {
                creator.cover = result.imageUrl;
                this.creatorSurface.invalidateItem(creator.name);
            } else {
                this._coverFailures.add(name);
            }
        } catch {
            this._coverFailures.add(creator.name);
        } finally {
            this._coverLoading.delete(creator.name);
        }
    }

    private _startCoverFetching(candidates: CreatorInfo[] = this.filteredCreators): void {
        if (this._coverFetchingInProgress) return;
        const needingCovers = candidates.filter(c =>
            !c.cover && !this._coverFailures.has(c.name) && !this._coverLoading.has(c.name)
        );
        if (needingCovers.length === 0) return;

        this._coverFetchingInProgress = true;
        this.requestIdleCallbackManaged(() => {
            this._fetchCoversForVisibleCreators(needingCovers).finally(() => {
                this._coverFetchingInProgress = false;
            });
        }, {timeout: 100});
    }

    private async _fetchCoversForVisibleCreators(creators: CreatorInfo[]): Promise<void> {
        const batchSize = 3;
        for (let i = 0; i < creators.length; i += batchSize) {
            const batch = creators.slice(i, i + batchSize);
            await Promise.allSettled(batch.map(c => this._fetchCreatorCover(c)));
            if (i + batchSize < creators.length) {
                await new Promise<void>(resolve => {
                    this.setTimeoutManaged(resolve, 200);
                });
            }
        }
    }

    private formatDuration(seconds = 0): string {
        if (seconds < 3600) {
            return t('dynamic:durationMinutes', {minutes: Math.floor(seconds / 60)});
        }
        return t('dynamic:durationHoursMinutes', {
            hours: Math.floor(seconds / 3600),
            minutes: Math.floor((seconds % 3600) / 60)
        });
    }

    private escapeHtml(text: unknown): string {
        const div = document.createElement('div');
        div.textContent = String(text ?? '');
        return div.innerHTML;
    }
}

export {CreatorsPage};
