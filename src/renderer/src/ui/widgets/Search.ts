/**
 * 顶栏搜索与筛选组件
 * - 左侧：搜索范围多选弹层（持久化）
 * - 中间：搜索输入框（切页清空）
 * - 右侧：曲库筛选弹层（人声/纯音乐 + 语言，跨页保留）
 */

import {debounce} from '@utils/index.js';
import {Component} from '@ui/base/Component';
import {t, th} from '@/shared/i18n';
import type {LibrarySearchField, Track, VocalType} from '@api/types/library';
import {
    ALL_SEARCH_FIELDS,
    libraryFilterService
} from '@/features/library/service/LibraryFilterService';
import {libraryDataService} from '@/features/library/service/LibraryDataService';

type DebouncedSearch = ((query: string) => void) & {
    cancel?: () => void;
};

function getSearchFieldLabel(field: LibrarySearchField): string {
    switch (field) {
        case 'title': return t('messages:searchFieldTitle');
        case 'artist': return t('messages:searchFieldArtist');
        case 'album': return t('messages:searchFieldAlbum');
        case 'composer': return t('messages:roleComposer');
        case 'lyricist': return t('messages:roleLyricist');
        case 'arranger': return t('messages:roleArranger');
        case 'mixer': return t('messages:roleMixer');
        case 'fileName': return t('messages:searchFieldFileName');
    }
}

function getVocalTypeLabel(type: VocalType): string {
    switch (type) {
        case 'vocal': return t('messages:vocalTypeVocal');
        case 'instrumental': return t('messages:vocalTypeInstrumental');
        case 'unknown': return t('messages:vocalTypeUnknown');
    }
}

class Search extends Component {
    private debouncedSearch: DebouncedSearch | null;
    declare element: HTMLInputElement | null;

    private scopeBtn: HTMLButtonElement | null = null;
    private scopeBadge: HTMLElement | null = null;
    private scopePopover: HTMLElement | null = null;
    private filterBtn: HTMLButtonElement | null = null;
    private filterBadge: HTMLElement | null = null;
    private filterPopover: HTMLElement | null = null;

    private scopeOpen = false;
    private filterOpen = false;
    private libraryTracks: Track[] = [];
    private filterUnsubscribe: (() => void) | null = null;
    private scopeUnsubscribe: (() => void) | null = null;
    private scopeTracksUnsubscribe: (() => void) | null = null;

    constructor() {
        super('#search-input');
        this.debouncedSearch = null;
        this.scopeBtn = document.getElementById('search-scope-btn') as HTMLButtonElement | null;
        this.scopeBadge = document.getElementById('search-scope-badge');
        this.scopePopover = document.getElementById('search-scope-popover');
        this.filterBtn = document.getElementById('library-filter-btn') as HTMLButtonElement | null;
        this.filterBadge = document.getElementById('library-filter-badge');
        this.filterPopover = document.getElementById('library-filter-popover');

        this.setupEventListeners();
        this.syncBadges();
    }

    setupEventListeners(): void {
        this.debouncedSearch = debounce(async (query) => {
            this.emit('queryChanged', query);
        }, 200) as DebouncedSearch;

        if (this.element && this.debouncedSearch) {
            this.addEventListenerManaged(this.element, 'input', (e: Event) => {
                const target = e.target as HTMLInputElement;
                const query = target.value.trim();
                if (query.length > 0) {
                    this.debouncedSearch?.(query);
                } else {
                    this.clearSearch();
                }
            });
            this.addEventListenerManaged(this.element, 'keydown', (e: Event) => {
                const event = e as KeyboardEvent;
                if (event.key === 'Escape' && this.element) {
                    this.element.value = '';
                    this.clearSearch();
                }
            });
        }

        if (this.scopeBtn) {
            this.addEventListenerManaged(this.scopeBtn, 'click', (e: Event) => {
                e.stopPropagation();
                this.filterOpen = false;
                this.scopeOpen = !this.scopeOpen;
                this.renderPopovers();
            });
        }

        if (this.filterBtn) {
            this.addEventListenerManaged(this.filterBtn, 'click', async (e: Event) => {
                e.stopPropagation();
                this.scopeOpen = false;
                this.filterOpen = !this.filterOpen;
                if (this.filterOpen && libraryFilterService.getScopeTracks() === null && this.libraryTracks.length === 0) {
                    try {
                        this.libraryTracks = await libraryDataService.getTracks();
                    } catch {
                    }
                }
                this.renderPopovers();
            });
        }

        if (this.scopePopover) {
            this.addEventListenerManaged(this.scopePopover, 'click', (e: Event) => {
                e.stopPropagation();
            });
        }

        if (this.filterPopover) {
            this.addEventListenerManaged(this.filterPopover, 'click', (e: Event) => {
                e.stopPropagation();
            });
        }

        this.addEventListenerManaged(document, 'click', () => {
            if (this.scopeOpen || this.filterOpen) {
                this.scopeOpen = false;
                this.filterOpen = false;
                this.renderPopovers();
            }
        });

        this.addAPIEventListenerManaged('libraryUpdated', (tracks: Track[]) => {
            if (Array.isArray(tracks)) {
                this.libraryTracks = tracks;
                if (this.filterOpen) {
                    this.renderFilterPopover();
                }
            }
        });

        this.filterUnsubscribe = libraryFilterService.onFilterChanged(() => {
            this.syncBadges();
            if (this.filterOpen) {
                this.renderFilterPopover();
            }
        });

        this.scopeUnsubscribe = libraryFilterService.onSearchScopeChanged(() => {
            this.syncBadges();
            if (this.scopeOpen) {
                this.renderScopePopover();
            }
        });

        this.scopeTracksUnsubscribe = libraryFilterService.onScopeTracksChanged(() => {
            if (this.filterOpen) {
                this.renderFilterPopover();
            }
        });
    }

    private syncBadges(): void {
        const customScope = libraryFilterService.isCustomSearchScope();
        const scopeCount = libraryFilterService.getSearchFields().length;
        if (this.scopeBtn) {
            this.scopeBtn.classList.toggle('active', customScope);
            this.scopeBtn.setAttribute('aria-expanded', this.scopeOpen ? 'true' : 'false');
        }
        if (this.scopeBadge) {
            this.scopeBadge.hidden = !customScope;
            this.scopeBadge.textContent = customScope ? String(scopeCount) : '';
        }

        const filterCount = libraryFilterService.getActiveFilterCount();
        const hasFilters = filterCount > 0;
        if (this.filterBtn) {
            this.filterBtn.classList.toggle('active', hasFilters);
            this.filterBtn.setAttribute('aria-expanded', this.filterOpen ? 'true' : 'false');
        }
        if (this.filterBadge) {
            this.filterBadge.hidden = !hasFilters;
            this.filterBadge.textContent = hasFilters ? String(filterCount) : '';
        }
    }

    private renderPopovers(): void {
        if (this.scopePopover) {
            this.scopePopover.hidden = !this.scopeOpen;
            if (this.scopeOpen) this.renderScopePopover();
        }
        if (this.filterPopover) {
            this.filterPopover.hidden = !this.filterOpen;
            if (this.filterOpen) this.renderFilterPopover();
        }
        this.syncBadges();
    }

    private renderScopePopover(): void {
        if (!this.scopePopover) return;
        const activeFields = libraryFilterService.getSearchFields();
        const checkSvg = '<svg class="m3-check-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
        this.scopePopover.innerHTML = `
            <div class="m3-popover-header">
                <span class="m3-popover-title">${th('messages:searchScope')}</span>
                <button type="button" class="m3-text-btn" data-action="reset-scope">${th('app:reset')}</button>
            </div>
            <div class="m3-popover-list">
                ${ALL_SEARCH_FIELDS.map(field => {
                    const checked = activeFields.includes(field);
                    return `
                        <label class="m3-popover-check-item ${checked ? 'is-checked' : ''}">
                            <input type="checkbox" class="m3-checkbox-native" value="${field}" ${checked ? 'checked' : ''}>
                            <span class="m3-checkbox-box" aria-hidden="true">${checkSvg}</span>
                            <span class="m3-check-label">${this.escapeHtml(getSearchFieldLabel(field))}</span>
                        </label>
                    `;
                }).join('')}
            </div>
        `;

        this.scopePopover.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(input => {
            input.addEventListener('change', () => {
                const field = input.value as LibrarySearchField;
                const before = libraryFilterService.getSearchFields();
                const after = libraryFilterService.toggleSearchField(field);
                if (before.length === after.length && before.every((v, i) => v === after[i])) {
                    input.checked = true;
                    return;
                }
                this.emit('searchScopeChanged', after);
            });
        });

        this.scopePopover.querySelector('[data-action="reset-scope"]')?.addEventListener('click', () => {
            const fields = libraryFilterService.resetSearchFields();
            this.emit('searchScopeChanged', fields);
        });
    }

    private renderFilterPopover(): void {
        if (!this.filterPopover) return;
        const criteria = libraryFilterService.getFilterCriteria();
        const activeTracks = libraryFilterService.getScopeTracks() ?? this.libraryTracks;
        const vocalTypes = libraryFilterService.getAvailableVocalTypes(activeTracks);
        const languages = libraryFilterService.getAvailableLanguages(activeTracks);
        const hasFilters = libraryFilterService.hasActiveFilters();

        const chipCheckSvg = '<svg class="m3-chip-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
        this.filterPopover.innerHTML = `
            <div class="m3-popover-header">
                <span class="m3-popover-title">${th('messages:libraryFilter')}</span>
                <button type="button" class="m3-text-btn" data-action="reset-filter" ${hasFilters ? '' : 'disabled'}>${th('messages:clearFilters')}</button>
            </div>
            <div class="m3-popover-section">
                <div class="m3-popover-section-title">${th('messages:vocalTypeLabel')}</div>
                ${vocalTypes.length > 0 ? `
                    <div class="m3-chip-group">
                        ${vocalTypes.map(item => {
                            const active = criteria.vocalTypes.includes(item.type);
                            return `
                                <button type="button" class="m3-filter-chip ${active ? 'active' : ''}" data-vocal-type="${item.type}" aria-pressed="${active ? 'true' : 'false'}">
                                    ${active ? chipCheckSvg : ''}
                                    <span>${this.escapeHtml(getVocalTypeLabel(item.type))}</span>
                                    <span class="m3-chip-count">${item.count}</span>
                                </button>
                            `;
                        }).join('')}
                    </div>
                ` : `<div class="m3-popover-empty">${th('app:0Tracks')}</div>`}
            </div>
            <div class="m3-popover-section">
                <div class="m3-popover-section-title">${th('messages:languageLabel')}</div>
                ${languages.length > 0 ? `
                    <div class="m3-chip-group m3-language-chip-list">
                        ${languages.map(lang => {
                            const active = criteria.languages.includes(lang.code);
                            return `
                                <button type="button" class="m3-filter-chip ${active ? 'active' : ''}" data-language="${this.escapeHtml(lang.code)}" aria-pressed="${active ? 'true' : 'false'}">
                                    ${active ? chipCheckSvg : ''}
                                    <span>${this.escapeHtml(lang.label)}</span>
                                    <span class="m3-chip-count">${lang.count}</span>
                                </button>
                            `;
                        }).join('')}
                    </div>
                ` : `<div class="m3-popover-empty">${th('messages:noLanguageTagsYet')}</div>`}
            </div>
        `;

        this.filterPopover.querySelectorAll<HTMLButtonElement>('[data-vocal-type]').forEach(btn => {
            btn.addEventListener('click', () => {
                const type = btn.dataset.vocalType as VocalType;
                const next = libraryFilterService.toggleVocalType(type);
                this.emit('filterChanged', next);
            });
        });

        this.filterPopover.querySelectorAll<HTMLButtonElement>('[data-language]').forEach(btn => {
            btn.addEventListener('click', () => {
                const code = btn.dataset.language || '';
                const next = libraryFilterService.toggleLanguage(code);
                this.emit('filterChanged', next);
            });
        });

        this.filterPopover.querySelector('[data-action="reset-filter"]')?.addEventListener('click', () => {
            const next = libraryFilterService.clearFilters();
            this.emit('filterChanged', next);
        });
    }

    clearSearch(): void {
        this.debouncedSearch?.cancel?.();
        this.emit('queryChanged', '');
    }

    clearValue(notifyChange = true): void {
        if (this.element) {
            this.element.value = '';
        }
        if (notifyChange) {
            this.clearSearch();
        } else {
            this.debouncedSearch?.cancel?.();
        }
    }

    focusInput(): void {
        this.element?.focus();
    }

    private escapeHtml(text: string): string {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    destroy(): void {
        if (this.debouncedSearch && typeof this.debouncedSearch.cancel === 'function') {
            this.debouncedSearch.cancel();
        }
        this.debouncedSearch = null;
        this.filterUnsubscribe?.();
        this.filterUnsubscribe = null;
        this.scopeUnsubscribe?.();
        this.scopeUnsubscribe = null;
        this.scopeTracksUnsubscribe?.();
        this.scopeTracksUnsubscribe = null;

        if (this.element && !this.isDestroyed) {
            this.element.value = '';
        }

        super.destroy();
    }
}

export {Search};
