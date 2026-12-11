import {th, htmlT, t} from '@/shared/i18n';

/**
 * 艺术家页组件
 */

import {Component} from "@ui/base/Component";
import {
    libraryPageDataService,
    type ArtistSortKey,
    type CoverLookupResult as CoverResult,
    type LibraryArtistInfo as ArtistInfo,
    type SortDirection
} from "@/features/library/service/LibraryPageDataService";
import {
    artistViewModePreferenceService,
    trackCoverNetworkPreferenceService
} from "@/features/settings/service";
import {TrackCollectionDetail} from "@ui/components/TrackCollectionDetail";
import {
    AdaptiveCollectionSurface,
    applyCollectionSearch,
    MasterDetailViewHost,
    type CollectionLayout
} from '@ui/collections';
import type {Unsubscribe} from "@api/types/common";
import type {ArtistViewMode} from "@api/types/settings";
import type {Track} from "@api/types/track";
import {MainContentScrollCoordinator} from '@/app/runtime/MainContentScrollCoordinator';

type ArtistViewSize = 's' | 'm' | 'l';

const ARTIST_COVER_SIZES: Record<ArtistViewSize, number> = {
    s: 110,
    m: 150,
    l: 200
};

class ArtistsPage extends Component {
    private container: any;
    private readonly listRoot: HTMLElement;
    private readonly detailRoot: HTMLElement;
    private readonly scroll: MainContentScrollCoordinator;
    private tracks: Track[];
    private artists: ArtistInfo[];
    private filteredArtists: ArtistInfo[];
    private selectedArtist: ArtistInfo | null;
    private viewMode: ArtistViewMode;
    private viewSize: ArtistViewSize;
    private sortBy: ArtistSortKey;
    private sortDirection: SortDirection;
    private searchQuery: string;
    private listenersSetup: boolean;
    private _coverFailures: Set<string>;
    private _coverLoading: Set<string>;
    private _coverFetchingInProgress: boolean;
    private coverGeneration: number;
    private coverPreferenceUnsubscribe: Unsubscribe | null;
    private isVisible: boolean;
    private renderDirty = true;
    private listRenderDirty = true;
    private readonly masterDetailHost: MasterDetailViewHost;
    private readonly artistSurface: AdaptiveCollectionSurface<ArtistInfo>;
    private readonly trackCollectionDetail: TrackCollectionDetail;

    constructor(container: string | Element | null, scroll: MainContentScrollCoordinator) {
        super(container);
        const pageRoot = this.element as HTMLElement;
        this.scroll = scroll;
        this.masterDetailHost = new MasterDetailViewHost(pageRoot, scroll, {
            listLocationKey: 'artists/list',
            detailLocationKey: identity => `artists/detail/${encodeURIComponent(identity)}`
        });
        this.listRoot = this.masterDetailHost.listRoot;
        this.listRoot.classList.add('artists-list-root');
        this.detailRoot = this.masterDetailHost.detailRoot;
        this.detailRoot.classList.add('artists-detail-root');
        this.container = this.listRoot;
        this.tracks = [];
        this.artists = [];
        this.filteredArtists = [];
        this.selectedArtist = null;
        this.viewMode = artistViewModePreferenceService.getMode();
        this.viewSize = 'm';
        this.sortBy = 'name';
        this.sortDirection = 'asc';
        this.searchQuery = '';
        this.listenersSetup = false; // 事件监听器是否已设置
        this._coverFailures = new Set(); // 记录封面获取失败的艺术家
        this._coverLoading = new Set(); // 记录正在加载封面的艺术家
        this._coverFetchingInProgress = false; // 防止重复启动封面获取
        this.coverGeneration = 0;
        this.isVisible = false;
        this.setupArtistListEventDelegation();
        this.artistSurface = new AdaptiveCollectionSurface<ArtistInfo>({
            getKey: artist => artist.name,
            renderItem: artist => this.renderArtistLibraryItem(artist)
        }, {
            onRenderedRangeChange: keys => {
                const visibleArtists = keys
                    .map(key => this.findArtistByKey(String(key)))
                    .filter((artist): artist is ArtistInfo => artist !== null);
                this._startCoverFetching(visibleArtists);
            },
            restoreScrollOffset: scrollTop => this.masterDetailHost.restoreListOffset(scrollTop)
        });
        this.masterDetailHost.attachSurface(this.artistSurface);
        this.trackCollectionDetail = new TrackCollectionDetail(this.detailRoot, {
            onBack: () => void this.closeArtistDetail(),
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
                    this.selectedArtist?.tracks || []
                );
            }
        }, {
            observeNetworkPreference: false,
            scroll: this.scroll,
            scrollKey: 'artists-detail'
        });
        this.coverPreferenceUnsubscribe = trackCoverNetworkPreferenceService.onChanged((enabled) => {
            this.coverGeneration++;
            this._coverFetchingInProgress = false;
            this._coverLoading.clear();
            this._coverFailures.clear();
            this.renderDirty = true;
            if (this.selectedArtist) this.listRenderDirty = true;
            if (!enabled) {
                const selectedArtistName = this.selectedArtist?.name;
                this.processArtists();
                this.selectedArtist = selectedArtistName !== undefined
                    ? this.artists.find(artist => artist.name === selectedArtistName) || null
                    : null;
                if (this.isVisible) {
                    this.render();
                }
            } else if (this.isVisible) {
                if (this.selectedArtist) {
                    this.render();
                } else {
                    this._startCoverFetching();
                }
            }
        });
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
        if (!this.selectedArtist && this.masterDetailHost.getLocation().kind === 'detail') {
            await this.masterDetailHost.returnToList();
        }

        // 只有在没有tracks数据时才获取，避免重复调用
        if (!this.tracks || this.tracks.length === 0) {
            const pageData = await libraryPageDataService.getArtists();
            if (!this.isVisible || viewGeneration !== this.coverGeneration) return;
            this.tracks = pageData.tracks as Track[];
            this.artists = pageData.artists as ArtistInfo[];
            this.applySearchFilter(false);
            this.renderDirty = true;
        }

        if (this.renderDirty || !this.listRoot.firstElementChild) {
            this.render();
        }
    }

    // 生成tracks的简单哈希值
    _generateTracksHash(tracks: Track[]): string {
        if (!tracks || tracks.length === 0) return 'empty';
        const sample = tracks.slice(0, 3).map(t => t.filePath || t.title).join('|');
        return `${tracks.length}_${sample}`;
    }

    hide(): void {
        this.coverGeneration++;
        this.isVisible = false;
        this.masterDetailHost.suspend();
        this.trackCollectionDetail.hide();
        this.selectedArtist = null;
        if (this.element instanceof HTMLElement) {
            this.element.style.display = 'none';
        }
    }

    destroy(): void {
        this.masterDetailHost.destroy();
        this.trackCollectionDetail.destroy();

        this.tracks.length = 0;
        this.artists.length = 0;
        this.filteredArtists.length = 0;
        this.selectedArtist = null;
        this.listenersSetup = false;

        // 清理封面获取相关状态
        if (this._coverFailures) {
            this._coverFailures.clear();
        }
        if (this._coverLoading) {
            this._coverLoading.clear();
        }
        this._coverFetchingInProgress = false;
        this.coverPreferenceUnsubscribe?.();
        this.coverPreferenceUnsubscribe = null;

        super.destroy();
    }

    setupElements(): void {
        this.container = this.listRoot;
    }

    setupAPIListeners(): void {
        // 监听音乐库更新
        this.addAPIEventListenerManaged('libraryUpdated', (tracks: Track[]) => {
            const selectedArtistName = this.selectedArtist?.name;
            this.tracks = tracks;
            this.processArtists();
            this.selectedArtist = selectedArtistName !== undefined
                ? this.artists.find((artist) => artist.name === selectedArtistName) || null
                : null;
            this.renderDirty = true;
            if (this.selectedArtist) this.listRenderDirty = true;
            if (this.isVisible) this.render();
        });
    }

    private setupArtistListEventDelegation(): void {
        this.addEventListenerManaged(this.listRoot, 'click', (event: Event) => {
            const target = event.target instanceof Element ? event.target : null;
            const item = target?.closest<HTMLElement>('.artist-library-item');
            const artist = this.findArtistByKey(item?.dataset.artist);
            if (!artist || !item) {
                return;
            }

            this.showArtistDetailWithTransition(artist, item);
        });

        this.addEventListenerManaged(this.listRoot, 'contextmenu', (event: Event) => {
            const mouseEvent = event as MouseEvent;
            const target = event.target instanceof Element ? event.target : null;
            const item = target?.closest<HTMLElement>('.artist-library-item');
            const artist = this.findArtistByKey(item?.dataset.artist);
            if (!artist || !item) {
                return;
            }

            mouseEvent.preventDefault();
            if (artist.tracks.length > 0) {
                this.emit('collectionRightClick', artist.tracks, mouseEvent.clientX, mouseEvent.clientY);
            }
        });
    }

    private findArtistByKey(key: string | undefined): ArtistInfo | null {
        if (key === undefined) {
            return null;
        }
        return this.filteredArtists.find((artist) => artist.name === key) || null;
    }

    processArtists(): void {
        this.artists = libraryPageDataService.buildArtists(this.tracks as any) as ArtistInfo[];
        libraryPageDataService.sortArtists(this.artists, this.sortBy, this.sortDirection);
        this.applySearchFilter(false);
    }

    render(): void {
        if (!this.container) return;

        if (this.selectedArtist) {
            this.renderArtistDetail();
        } else {
            this.renderArtistsList();
        }
        this.renderDirty = false;
    }

    renderArtistsList(): void {
        this.container = this.listRoot;
        this.listRoot.style.display = 'block';
        this.detailRoot.style.display = 'none';
        this.trackCollectionDetail.hide();
        const coverSize = ARTIST_COVER_SIZES[this.viewSize];
        this.container.innerHTML = `
            <div class="page-content artists-page modern-artists albumsx artistsx page">
                <div class="albumsx-toolbar">
                    <div class="left cluster">
                        <div class="title">
                            <span class="disc" aria-hidden>🎤</span>
                            <span data-i18n="app:artists">${th('app:artists')}</span>
                            <em class="muted">${htmlT('common:artists', {count: this.artists.length})}</em>
                        </div>
                        <div class="segmented" role="tablist" aria-label="${th('audit:avatarSize')}" data-i18n-aria-label="audit:avatarSize">
                            <button class="seg-btn ${this.viewSize === 's' ? 'active' : ''}" data-size="s" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:small">${th('messages:small')}</button>
                            <button class="seg-btn ${this.viewSize === 'm' ? 'active' : ''}" data-size="m" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:medium">${th('messages:medium')}</button>
                            <button class="seg-btn ${this.viewSize === 'l' ? 'active' : ''}" data-size="l" ${this.viewMode === 'list' ? 'disabled' : ''} data-i18n="messages:large">${th('messages:large')}</button>
                        </div>
                    </div>
                    <div class="right cluster">
                        <div class="select">
                            <select id="artist-sort" aria-label="${th('audit:artistSortField')}" data-i18n-aria-label="audit:artistSortField">
                                <option value="name" ${this.sortBy === 'name' ? 'selected' : ''} data-i18n="messages:byArtistName">${th('messages:byArtistName')}</option>
                                <option value="tracks" ${this.sortBy === 'tracks' ? 'selected' : ''} data-i18n="messages:byTrackCount">${th('messages:byTrackCount')}</option>
                            </select>
                        </div>
                        <button class="sort-direction-btn" id="artist-sort-direction" type="button"
                                title="${th('common:sortToggle')}" data-i18n-title="common:sortToggle"
                                aria-label="${th('common:sortToggle')}" data-i18n-aria-label="common:sortToggle">
                            ${this.sortDirection === 'asc' ? '↑' : '↓'}
                        </button>
                        <div class="search-inline">
                            <input type="text" id="artist-search" value="${this.escapeHtml(this.searchQuery)}" placeholder="${th('messages:searchArtists')}" data-i18n-placeholder="messages:searchArtists">
                        </div>
                        <div class="segmented" role="tablist" aria-label="${th('audit:viewMode')}" data-i18n-aria-label="audit:viewMode">
                            <button class="seg-btn seg-icon-btn ${this.viewMode === 'grid' ? 'active' : ''}" data-view="grid" title="${th('messages:grid')}" data-i18n-title="messages:grid" aria-label="${th('messages:grid')}" data-i18n-aria-label="messages:grid"><svg class="seg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h8v8H3V3zm2 2v4h4V5H5zm8-2h8v8h-8V3zm2 2v4h4V5h-4zM3 13h8v8H3v-8zm2 2v4h4v-4H5zm8-2h8v8h-8v-8zm2 2v4h4v-4h-4z"/></svg></button>
                            <button class="seg-btn seg-icon-btn ${this.viewMode === 'list' ? 'active' : ''}" data-view="list" title="${th('messages:list')}" data-i18n-title="messages:list" aria-label="${th('messages:list')}" data-i18n-aria-label="messages:list"><svg class="seg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h2v2H3V5zm4 0h14v2H7V5zM3 11h2v2H3v-2zm4 0h14v2H7v-2zM3 17h2v2H3v-2zm4 0h14v2H7v-2z"/></svg></button>
                        </div>
                    </div>
                </div>

                ${this.artists.length > 0 ? `
                    <div class="artists-browser ${this.viewMode}-view" style="--cover:${coverSize}px;">
                        <div class="artist-surface-root"></div>
                        <div class="artists-no-results" hidden data-i18n="messages:noMatchingArtists">${th('messages:noMatchingArtists')}</div>
                    </div>
                ` : `
                    <div class="albumsx-empty">
                        <div class="icon">
                            <svg viewBox="0 0 24 24"><path d="M12,4A4,4 0 0,1 16,8A4,4 0 0,1 12,12A4,4 0 0,1 8,8A4,4 0 0,1 12,4M12,14C16.42,14 20,15.79 20,18V20H4V18C4,15.79 7.58,14 12,14Z"/></svg>
                        </div>
                        <h3 data-i18n="messages:noArtistsYet">${th('messages:noArtistsYet')}</h3>
                        <p data-i18n="messages:addMusicToDisplayArtistsFromYourLibraryHere">${th('messages:addMusicToDisplayArtistsFromYourLibraryHere')}</p>
                    </div>
                `}
            </div>
        `;

        this.setupEventListeners();
        this.updateArtistSurface();
        this.listRenderDirty = false;
    }

    // 设置事件监听器
    setupEventListeners(): void {
        // 搜索功能
        const searchInput = this.container.querySelector('#artist-search');
        if (searchInput) {
            searchInput.addEventListener('input', (e: Event) => {
                this.filterArtists((e.target as HTMLInputElement).value);
            });
        }

        const sortSelect = this.container.querySelector('#artist-sort') as HTMLSelectElement | null;
        sortSelect?.addEventListener('change', () => {
            this.sortBy = sortSelect.value as ArtistSortKey;
            this.applyArtistSort();
        });

        this.container.querySelector('#artist-sort-direction')?.addEventListener('click', () => {
            this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
            this.applyArtistSort();
        });

        this.container.querySelectorAll('[data-size]').forEach((btn: HTMLElement) => {
            btn.addEventListener('click', () => {
                const size = btn.dataset.size;
                if (isArtistViewSize(size) && size !== this.viewSize) {
                    this.viewSize = size;
                    this.renderArtistsList();
                }
            });
        });

        // 视图模式切换
        this.container.querySelectorAll('[data-view]').forEach((btn: HTMLElement) => {
            btn.addEventListener('click', () => {
                const newMode = btn.dataset.view;
                if (isArtistViewMode(newMode) && newMode !== this.viewMode) {
                    this.switchViewMode(newMode);
                }
            });
        });

    }

    // 艺术家详情显示
    showArtistDetailWithTransition(artist: ArtistInfo, element: HTMLElement): void {
        // 获取点击的封面元素
        const avatarImg = element.querySelector('.artist-avatar img');

        if (!avatarImg) {
            // 如果找不到头像，直接显示详情页面
            return this.showArtistDetail(artist);
        }

        // 执行封面飞入动画
        this.animateToArtistDetail(element, artist, avatarImg as HTMLImageElement);
    }

    // 封面飞入过渡动画：共享元素转场
    animateToArtistDetail(sourceElement: HTMLElement, artist: ArtistInfo, sourceImg: HTMLImageElement): void {
        void sourceElement;
        if (!sourceImg) return this.showArtistDetail(artist);

        const srcRect = sourceImg.getBoundingClientRect();
        const srcContainer = sourceImg.closest('.artist-avatar');

        const srcRadius = srcContainer ? getComputedStyle(srcContainer).borderRadius : '50%';

        // 渲染艺术家详情页面
        this.masterDetailHost.enterDetail(artist.name);
        this.selectedArtist = artist;
        this.render();

        const targetAvatar = this.container.querySelector('.detail-target-avatar');
        const targetImg = targetAvatar ? targetAvatar.querySelector('img') : null;

        if (!targetAvatar || !targetImg) {
            return;
        }

        // 准备详情页面内容的分层进入动画
        this.prepareArtistDetailSequence();

        // 强制布局以确保目标位置准确
        void targetAvatar.offsetHeight;
        const dstRect = targetAvatar.getBoundingClientRect();

        // 创建飞入动画的幽灵元素
        const ghostWrap = document.createElement('div');
        const ghost = sourceImg.cloneNode(true) as HTMLImageElement;

        Object.assign(ghostWrap.style, {
            position: 'fixed',
            left: `${srcRect.left}px`,
            top: `${srcRect.top}px`,
            width: `${srcRect.width}px`,
            height: `${srcRect.height}px`,
            borderRadius: srcRadius,
            overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0,0,0,.3)',
            zIndex: '9999',
            willChange: 'transform, border-radius',
            transformOrigin: 'top left',
            pointerEvents: 'none'
        });

        Object.assign(ghost.style, {
            width: '100%',
            height: '100%',
            objectFit: 'cover'
        });

        document.body.appendChild(ghostWrap);
        ghostWrap.appendChild(ghost);

        // 隐藏目标头像但保留布局
        const prevVis = targetAvatar.style.visibility;
        targetAvatar.style.visibility = 'hidden';

        // 计算目标位移与缩放
        const dx = dstRect.left - srcRect.left;
        const dy = dstRect.top - srcRect.top;
        const sx = dstRect.width / srcRect.width;
        const sy = dstRect.height / srcRect.height;
        const dstRadius = getComputedStyle(targetAvatar).borderRadius;

        // 执行飞入动画
        const anim = ghostWrap.animate([
            {
                transform: 'translate(0px, 0px) scale(1, 1)',
                borderRadius: srcRadius
            },
            {
                transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
                borderRadius: dstRadius
            }
        ], {
            duration: 420,
            easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)',
            fill: 'forwards'
        });

        anim.onfinish = () => {
            this.requestAnimationFrameManaged(() => {
                // 显示目标头像，交叉淡入掩盖差异
                targetAvatar.style.visibility = prevVis;

                const fadeIn = targetImg.animate([
                    {opacity: 0},
                    {opacity: 1}
                ], {
                    duration: 140,
                    easing: 'ease-out',
                    fill: 'forwards'
                });

                const fadeOut = ghostWrap.animate([
                    {opacity: 1},
                    {opacity: 0}
                ], {
                    duration: 140,
                    easing: 'ease-out',
                    fill: 'forwards'
                });

                // 清理并开始内容分层进入动画
                Promise.allSettled([fadeIn.finished, fadeOut.finished]).finally(() => {
                    ghostWrap.remove();
                    this.runArtistDetailSequence();
                });
            });
        };
    }

    // 获取艺术家封面
    async _fetchArtistCover(artist: ArtistInfo): Promise<void> {
        const generation = this.coverGeneration;
        try {
            const artistName = this._sanitize(artist.name);
            if (!artistName) {
                this._coverFailures.add(artist.name);
                return;
            }

            // 避免重复请求
            if (this._coverFailures.has(artist.name) || this._coverLoading.has(artist.name)) {
                return;
            }

            // 显示加载态
            this._setArtistCardLoading(artist.name, true);
            this._coverLoading.add(artist.name);

            // 调用API获取艺术家封面
            // 只传艺术家名称，不传专辑名
            const result = await libraryPageDataService.findCollectionCover(
                artist.tracks,
                artistName,
                '',
                trackCoverNetworkPreferenceService.isEnabled()
            ) as CoverResult;
            if (
                generation === this.coverGeneration
                && result
                && result.success
                && result.imageUrl
            ) {
                // 更新艺术家数据
                artist.cover = result.imageUrl;
                this.artistSurface.invalidateItem(artist.name);
            } else {
                this._coverFailures.add(artist.name);
                console.log('❌ 艺术家封面获取失败:', artistName, result?.error);
            }
        } catch (e) {
            console.warn('获取艺术家封面失败:', artist?.name, getErrorMessage(e));
            this._coverFailures.add(artist.name);
        } finally {
            this._setArtistCardLoading(artist.name, false);
            this._coverLoading.delete(artist.name);
        }
    }

    // 字符串清理方法
    _sanitize(val: unknown): string {
        if (val == null) return '';
        return String(val).trim();
    }

    // 设置艺术家卡片加载状态
    _setArtistCardLoading(artistName: string, isLoading: boolean): void {
        const artistCards = this.listRoot.querySelectorAll<HTMLElement>(`[data-artist="${CSS.escape(artistName)}"]`);
        artistCards.forEach((card: HTMLElement) => {
            const img = card.querySelector('img');
            if (img) {
                if (isLoading) {
                    img.style.opacity = '0.6';
                    img.style.filter = 'blur(1px)';
                } else {
                    img.style.opacity = '';
                    img.style.filter = '';
                }
            }
        });
    }

    // 启动封面获取流程
    _startCoverFetching(candidates: ArtistInfo[] = this.filteredArtists): void {
        // 防止重复启动封面获取
        if (this._coverFetchingInProgress) {
            return;
        }

        // 检查是否有需要获取封面的艺术家
        const artistsNeedingCovers = candidates.filter((artist) =>
            !artist.cover &&
            !this._coverFailures.has(artist.name) &&
            !this._coverLoading.has(artist.name)
        );

        if (artistsNeedingCovers.length === 0) {
            return; // 没有需要获取封面的艺术家
        }

        this._coverFetchingInProgress = true;

        this.requestIdleCallbackManaged(() => {
            this._fetchCoversForVisibleArtists(candidates).finally(() => {
                this._coverFetchingInProgress = false;
            });
        }, {timeout: 100});
    }

    // 为可见的艺术家获取封面
    async _fetchCoversForVisibleArtists(candidates: ArtistInfo[]): Promise<void> {
        // 只为没有封面的艺术家获取封面
        const artistsNeedingCovers = candidates.filter((artist) =>
            !artist.cover &&
            !this._coverFailures.has(artist.name) &&
            !this._coverLoading.has(artist.name)
        );

        // 限制并发请求数量，避免过多请求
        const batchSize = 3;
        for (let i = 0; i < artistsNeedingCovers.length; i += batchSize) {
            const batch = artistsNeedingCovers.slice(i, i + batchSize);

            // 并发获取这一批的封面
            await Promise.allSettled(
                batch.map((artist) => this._fetchArtistCover(artist))
            );

            // 在批次之间添加小延迟，避免请求过于频繁
            if (i + batchSize < artistsNeedingCovers.length) {
                await new Promise<void>((resolve) => {
                    this.setTimeoutManaged(resolve, 200);
                });
            }
        }
    }

    // 准备艺术家详情页面内容的分层进入动画
    prepareArtistDetailSequence(): void {
        const title = this.container.querySelector('.artist-title');
        const stats = this.container.querySelector('.artist-stats-modern');
        const actions = this.container.querySelector('.artist-actions-modern');
        const tracksTitle = this.container.querySelector('.tracks-title');
        const albums = this.container.querySelectorAll('.album-orbit');

        const setInitialState = (elements: any) => {
            if (!elements) return;
            const els = elements instanceof NodeList ? Array.from(elements) : [elements];
            els.forEach((el: HTMLElement) => {
                if (el) {
                    el.style.opacity = '0';
                    el.style.transform = 'translateY(20px)';
                }
            });
        };

        setInitialState(title);
        setInitialState(stats);
        setInitialState(actions);
        setInitialState(tracksTitle);
        setInitialState(albums);
    }

    // 执行艺术家详情页面内容的分层进入动画
    runArtistDetailSequence(): void {
        const title = this.container.querySelector('.artist-title');
        const stats = this.container.querySelector('.artist-stats-modern');
        const actions = this.container.querySelector('.artist-actions-modern');
        const tracksTitle = this.container.querySelector('.tracks-title');
        const albums = this.container.querySelectorAll('.album-orbit');

        const animatePhase = (elements: any, delayBase: number) => {
            if (!elements) return;
            const els = elements instanceof NodeList ? Array.from(elements) : [elements];
            els.forEach((el: HTMLElement, i: number) => {
                if (el) {
                    el.animate([
                        {opacity: 0, transform: 'translateY(20px)'},
                        {opacity: 1, transform: 'translateY(0px)'}
                    ], {
                        duration: 300,
                        delay: delayBase + i * 50,
                        easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)',
                        fill: 'forwards'
                    });
                }
            });
        };

        // 分层动画序列：标题 → 统计 → 按钮 → 专辑标题 → 专辑列表
        animatePhase(title, 50);
        animatePhase(stats, 150);
        animatePhase(actions, 250);
        animatePhase(tracksTitle, 350);
        animatePhase(albums, 450);
    }

    // 过滤艺术家
    filterArtists(searchTerm: string): void {
        this.searchQuery = searchTerm;
        this.applySearchFilter();
    }

    private applySearchFilter(updateView = true): void {
        applyCollectionSearch({
            source: this.artists,
            query: this.searchQuery,
            getSearchableValues: artist => [artist.name],
            commit: results => this.filteredArtists = results,
            refresh: updateView ? {
                resetScroll: () => this.scroll.scrollToTop(),
                updateView: () => this.updateArtistsDisplay()
            } : undefined
        });
    }

    private applyArtistSort(): void {
        libraryPageDataService.sortArtists(this.artists, this.sortBy, this.sortDirection);
        this.applySearchFilter(false);
        this.renderArtistsList();
    }

    // 更新艺术家显示区域
    updateArtistsDisplay(): void {
        const browser = this.listRoot.querySelector('.artists-browser');
        if (browser) {
            browser.className = `artists-browser ${this.viewMode}-view`;
            this.updateArtistSurface();
        }
    }

    private updateArtistSurface(): void {
        const surfaceRoot = this.listRoot.querySelector<HTMLElement>('.artist-surface-root');
        const noResults = this.listRoot.querySelector<HTMLElement>('.artists-no-results');
        const scrollElement = document.querySelector<HTMLElement>('.main-content');
        if (!surfaceRoot || !scrollElement) {
            return;
        }

        surfaceRoot.style.display = this.filteredArtists.length === 0 ? 'none' : 'block';
        if (noResults) {
            noResults.hidden = this.filteredArtists.length !== 0;
        }
        this.artistSurface.mount(surfaceRoot, scrollElement);
        this.artistSurface.update(this.filteredArtists, this.getArtistCollectionLayout());
    }

    private getArtistCollectionLayout(): CollectionLayout {
        const coverSize = ARTIST_COVER_SIZES[this.viewSize];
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
            estimateRowSize: coverSize + 94,
            getColumnCount: width => Math.max(1, Math.floor((width + 20) / (gridCellWidth + 20))),
            overscan: 3
        };
    }

    private renderArtistLibraryItem(artist: ArtistInfo): string {
        const cover = artist.cover || 'assets/images/default-cover.svg';
        return `
            <div class="artist-library-item" data-artist="${this.escapeHtml(artist.name)}" tabindex="0">
                <div class="artist-avatar">
                    <img src="${cover}" alt="${this.escapeHtml(artist.name || t('app:unknownArtist'))}" loading="lazy">
                </div>
                <div class="artist-library-info">
                    <div class="artist-library-name" title="${this.escapeHtml(artist.name || t('app:unknownArtist'))}">${this.escapeHtml(artist.name || t('app:unknownArtist'))}</div>
                    <div class="artist-library-stats">
                        ${htmlT('common:tracks', {count: artist.tracks.length})} · ${htmlT('dynamic:albumCount', {count: artist.albums.size})}
                        ${this.viewMode === 'list' ? ` · ${this.formatDuration(artist.totalDuration)}` : ''}
                    </div>
                </div>
            </div>
        `;
    }

    // 切换视图模式
    switchViewMode(newMode: ArtistViewMode): void {
        this.viewMode = newMode;
        artistViewModePreferenceService.setMode(newMode);
        this.renderArtistsList();
    }

    renderArtistDetail(): void {
        if (!this.selectedArtist) return;

        const artist = this.selectedArtist;
        this.container = this.detailRoot;
        this.trackCollectionDetail.show({
            identity: artist.name,
            get title() { return artist.name || t('app:unknownArtist'); },
            get description() { return t('messages:artistTracks'); },
            cover: artist.cover,
            get backLabel() { return t('messages:backToArtists'); },
            get metadata() { return [t('dynamic:albumCount', {count: artist.albums.size})]; },
            tracks: [...artist.tracks],
            coverArtist: artist.name,
            coverAlbum: ''
        });
        return;
    }

    showArtistDetail(artist: ArtistInfo): void {
        this.masterDetailHost.enterDetail(artist.name);
        this.selectedArtist = artist;
        this.render();
    }

    private async closeArtistDetail(): Promise<void> {
        this.selectedArtist = null;
        this.trackCollectionDetail.hide();
        if (this.listRenderDirty || !this.listRoot.firstElementChild) {
            this.renderArtistsList();
        }
        this.container = this.listRoot;
        await this.masterDetailHost.returnToList();
    }

    formatDuration(seconds: number = 0): string {
        if (seconds < 3600) {
            const minutes = Math.floor(seconds / 60);
            return t('dynamic:durationMinutes', {minutes: minutes});
        } else {
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            return t('dynamic:durationHoursMinutes', {hours: hours, minutes: minutes});
        }
    }

    // HTML转义
    escapeHtml(text: unknown): string {
        const div = document.createElement('div');
        div.textContent = String(text ?? '');
        return div.innerHTML;
    }
}

function isArtistViewMode(value: unknown): value is ArtistViewMode {
    return value === 'grid' || value === 'list';
}

function isArtistViewSize(value: unknown): value is ArtistViewSize {
    return value === 's' || value === 'm' || value === 'l';
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export { ArtistsPage };
