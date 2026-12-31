import {th} from '@/shared/i18n';

export function sortDirectionButton(id: string, field: string, direction: 'asc' | 'desc'): string {
    const kind = field === 'year' || field === 'lastScan' ? 'Time'
        : field === 'tracks' || field === 'bindings' ? 'Count' : '';
    const key = `common:sort${kind}${direction === 'asc' ? 'Ascending' : 'Descending'}`;
    return `<button class="sort-direction-btn" id="${id}" type="button"
                    title="${th(key)}" data-i18n-title="${key}"
                    aria-label="${th(key)}" data-i18n-aria-label="${key}">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"
             fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round">
            <path d="${direction === 'asc' ? 'M3 6h6 M3 12h12 M3 18h18' : 'M3 6h18 M3 12h12 M3 18h6'}"/>
        </svg>
    </button>`;
}
