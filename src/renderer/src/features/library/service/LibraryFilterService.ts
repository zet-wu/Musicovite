import type {LibrarySearchField, Track, VocalType} from '@api/types/library';
import {getLocalizedLanguageName} from '@/shared/metadata/languageLabels';
import {getLocale} from '@/shared/i18n';

const SEARCH_SCOPE_STORAGE_KEY = 'musicovite-search-scope-v1';

export const ALL_SEARCH_FIELDS: readonly LibrarySearchField[] = [
    'title',
    'artist',
    'album',
    'composer',
    'lyricist',
    'arranger',
    'mixer',
    'fileName'
];

export const DEFAULT_SEARCH_FIELDS: readonly LibrarySearchField[] = [
    'title',
    'artist',
    'album',
    'fileName'
];

export const ALL_VOCAL_TYPES: readonly VocalType[] = [
    'vocal',
    'instrumental',
    'unknown'
];

export interface LibraryFilterCriteria {
    vocalTypes: VocalType[];
    languages: string[];
}

export interface LanguageOption {
    code: string;
    label: string;
    count: number;
}

export interface VocalTypeOption {
    type: VocalType;
    count: number;
}

type FilterListener = (criteria: LibraryFilterCriteria) => void;
type SearchScopeListener = (fields: LibrarySearchField[]) => void;
type ScopeTracksListener = () => void;

export class LibraryFilterService {
    private searchFields: LibrarySearchField[];
    private vocalTypes: VocalType[] = [];
    private languages: string[] = [];
    private scopeOwnerId: string | null = null;
    private scopeTracks: Track[] | null = null;
    private readonly filterListeners = new Set<FilterListener>();
    private readonly searchScopeListeners = new Set<SearchScopeListener>();
    private readonly scopeTracksListeners = new Set<ScopeTracksListener>();

    constructor() {
        this.searchFields = this.loadSearchFields();
    }

    private loadSearchFields(): LibrarySearchField[] {
        try {
            const raw = typeof localStorage !== 'undefined'
                ? localStorage.getItem(SEARCH_SCOPE_STORAGE_KEY)
                : null;
            if (!raw) return [...DEFAULT_SEARCH_FIELDS];
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                const valid = parsed.filter((item): item is LibrarySearchField =>
                    ALL_SEARCH_FIELDS.includes(item as LibrarySearchField)
                );
                if (valid.length > 0) {
                    return Array.from(new Set(valid));
                }
            }
        } catch {
        }
        return [...DEFAULT_SEARCH_FIELDS];
    }

    private saveSearchFields(): void {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(SEARCH_SCOPE_STORAGE_KEY, JSON.stringify(this.searchFields));
            }
        } catch {
        }
    }

    getSearchFields(): LibrarySearchField[] {
        return [...this.searchFields];
    }

    setSearchFields(fields: LibrarySearchField[]): LibrarySearchField[] {
        const valid = Array.from(new Set(
            fields.filter((f): f is LibrarySearchField => ALL_SEARCH_FIELDS.includes(f))
        ));
        this.searchFields = valid.length > 0 ? valid : [...DEFAULT_SEARCH_FIELDS];
        this.saveSearchFields();
        this.emitSearchScopeChanged();
        return this.getSearchFields();
    }

    toggleSearchField(field: LibrarySearchField): LibrarySearchField[] {
        if (!ALL_SEARCH_FIELDS.includes(field)) return this.getSearchFields();
        const exists = this.searchFields.includes(field);
        if (exists) {
            if (this.searchFields.length <= 1) {
                // 至少保留一个搜索范围，避免全部取消后无匹配字段
                return this.getSearchFields();
            }
            this.searchFields = this.searchFields.filter(item => item !== field);
        } else {
            this.searchFields = ALL_SEARCH_FIELDS.filter(
                item => item === field || this.searchFields.includes(item)
            );
        }
        this.saveSearchFields();
        this.emitSearchScopeChanged();
        return this.getSearchFields();
    }

    resetSearchFields(): LibrarySearchField[] {
        this.searchFields = [...DEFAULT_SEARCH_FIELDS];
        this.saveSearchFields();
        this.emitSearchScopeChanged();
        return this.getSearchFields();
    }

    isCustomSearchScope(): boolean {
        if (this.searchFields.length !== DEFAULT_SEARCH_FIELDS.length) return true;
        return DEFAULT_SEARCH_FIELDS.some(field => !this.searchFields.includes(field));
    }

    getFilterCriteria(): LibraryFilterCriteria {
        return {
            vocalTypes: [...this.vocalTypes],
            languages: [...this.languages]
        };
    }

    hasActiveFilters(): boolean {
        return this.vocalTypes.length > 0 || this.languages.length > 0;
    }

    getActiveFilterCount(): number {
        return this.vocalTypes.length + this.languages.length;
    }

    toggleVocalType(type: VocalType): LibraryFilterCriteria {
        if (!ALL_VOCAL_TYPES.includes(type)) return this.getFilterCriteria();
        if (this.vocalTypes.includes(type)) {
            this.vocalTypes = this.vocalTypes.filter(item => item !== type);
        } else {
            this.vocalTypes = [...this.vocalTypes, type];
        }
        this.emitFilterChanged();
        return this.getFilterCriteria();
    }

    toggleLanguage(code: string): LibraryFilterCriteria {
        const normalized = String(code || '').trim().toLowerCase();
        if (!normalized) return this.getFilterCriteria();
        if (this.languages.includes(normalized)) {
            this.languages = this.languages.filter(item => item !== normalized);
        } else {
            this.languages = [...this.languages, normalized];
        }
        this.emitFilterChanged();
        return this.getFilterCriteria();
    }

    clearFilters(): LibraryFilterCriteria {
        if (!this.hasActiveFilters()) return this.getFilterCriteria();
        this.vocalTypes = [];
        this.languages = [];
        this.emitFilterChanged();
        return this.getFilterCriteria();
    }

    /**
     * 按搜索词（受搜索范围约束）与筛选条件（人声/纯音乐 ∩ 语言）求交集过滤曲目列表
     */
    filterTracks(tracks: Track[], searchQuery = ''): Track[] {
        const trimmedQuery = searchQuery.trim().toLowerCase();
        const hasQuery = trimmedQuery.length > 0;
        const hasVocalFilter = this.vocalTypes.length > 0;
        const hasLangFilter = this.languages.length > 0;

        if (!hasQuery && !hasVocalFilter && !hasLangFilter) {
            return tracks;
        }

        const activeFields = new Set(this.searchFields.length > 0 ? this.searchFields : DEFAULT_SEARCH_FIELDS);
        const vocalSet = new Set(this.vocalTypes);
        const langSet = new Set(this.languages);

        return tracks.filter(track => {
            if (hasVocalFilter) {
                const trackVocalType: VocalType = track.vocalType || 'unknown';
                if (!vocalSet.has(trackVocalType)) return false;
            }

            if (hasLangFilter) {
                const trackLang = String(track.language || '').trim().toLowerCase();
                if (!trackLang || !langSet.has(trackLang)) return false;
            }

            if (hasQuery && !this.matchesSearchQuery(track, trimmedQuery, activeFields)) {
                return false;
            }

            return true;
        });
    }

    matchesSearchQuery(
        track: Track,
        normalizedQuery: string,
        fields: Set<LibrarySearchField> = new Set(this.searchFields)
    ): boolean {
        const matchStr = (value: unknown): boolean =>
            typeof value === 'string' && value.toLowerCase().includes(normalizedQuery);
        const matchList = (values: unknown): boolean =>
            Array.isArray(values) && values.some(item => matchStr(item));

        if (fields.has('title') && matchStr(track.title)) return true;
        if (fields.has('artist') && (matchStr(track.artist) || matchList(track.artists))) return true;
        if (fields.has('album') && matchStr(track.album)) return true;
        if (fields.has('composer') && matchList(track.credits?.composer)) return true;
        if (fields.has('lyricist') && matchList(track.credits?.lyricist)) return true;
        if (fields.has('arranger') && matchList(track.credits?.arranger)) return true;
        if (fields.has('mixer') && matchList(track.credits?.mixer)) return true;
        if (fields.has('fileName') && matchStr(track.fileName)) return true;
        return false;
    }

    getAvailableLanguages(tracks: Track[]): LanguageOption[] {
        const counts = new Map<string, number>();
        for (const track of tracks) {
            const code = String(track.language || '').trim().toLowerCase();
            if (!code) continue;
            counts.set(code, (counts.get(code) || 0) + 1);
        }
        // 确保已勾选但当前列表中计数为 0 的语言仍可见以便取消勾选
        for (const selected of this.languages) {
            if (!counts.has(selected)) {
                counts.set(selected, 0);
            }
        }

        const locale = getLocale();
        return Array.from(counts.entries())
            .map(([code, count]) => ({
                code,
                label: getLocalizedLanguageName(code),
                count
            }))
            .sort((a, b) => {
                if (a.code === 'zxx' && b.code !== 'zxx') return 1;
                if (b.code === 'zxx' && a.code !== 'zxx') return -1;
                return b.count - a.count || a.label.localeCompare(b.label, locale);
            });
    }

    getAvailableVocalTypes(tracks: Track[]): VocalTypeOption[] {
        const counts = new Map<VocalType, number>();
        for (const track of tracks) {
            const type: VocalType = track.vocalType || 'unknown';
            counts.set(type, (counts.get(type) || 0) + 1);
        }

        const options: VocalTypeOption[] = [];
        for (const type of ALL_VOCAL_TYPES) {
            const count = counts.get(type) || 0;
            // 仅展示当前页面存在的选项；若该项已在其他页面被选中，保留显示为 0 以便取消
            if (count > 0 || this.vocalTypes.includes(type)) {
                options.push({type, count});
            }
        }
        return options;
    }

    setScopeTracks(ownerId: string, tracks: Track[]): void {
        this.scopeOwnerId = ownerId;
        this.scopeTracks = tracks;
        this.emitScopeTracksChanged();
    }

    clearScopeTracks(ownerId?: string): void {
        if (ownerId !== undefined && this.scopeOwnerId !== ownerId) {
            return;
        }
        if (this.scopeOwnerId === null && this.scopeTracks === null) {
            return;
        }
        this.scopeOwnerId = null;
        this.scopeTracks = null;
        this.emitScopeTracksChanged();
    }

    getScopeTracks(): Track[] | null {
        return this.scopeTracks;
    }

    onFilterChanged(listener: FilterListener): () => void {
        this.filterListeners.add(listener);
        return () => this.filterListeners.delete(listener);
    }

    onSearchScopeChanged(listener: SearchScopeListener): () => void {
        this.searchScopeListeners.add(listener);
        return () => this.searchScopeListeners.delete(listener);
    }

    onScopeTracksChanged(listener: ScopeTracksListener): () => void {
        this.scopeTracksListeners.add(listener);
        return () => this.scopeTracksListeners.delete(listener);
    }

    private emitFilterChanged(): void {
        const snapshot = this.getFilterCriteria();
        this.filterListeners.forEach(listener => listener(snapshot));
    }

    private emitSearchScopeChanged(): void {
        const snapshot = this.getSearchFields();
        this.searchScopeListeners.forEach(listener => listener(snapshot));
    }

    private emitScopeTracksChanged(): void {
        this.scopeTracksListeners.forEach(listener => listener());
    }
}

export const libraryFilterService = new LibraryFilterService();
