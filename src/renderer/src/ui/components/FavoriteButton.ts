import {th} from '@/shared/i18n';

export function favoriteButton(pressed: boolean): string {
    const key = pressed ? 'messages:removeFromFavorites' : 'app:favorites';
    return `<button class="track-action-btn like-btn" type="button" data-action="like"
                    aria-pressed="${pressed}" title="${th(key)}" data-i18n-title="${key}"
                    aria-label="${th(key)}" data-i18n-aria-label="${key}">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.27 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09A6.04 6.04 0 0 1 16.5 3C19.58 3 22 5.42 22 8.5c0 3.77-3.4 6.86-8.55 11.54z"/>
        </svg>
    </button>`;
}
