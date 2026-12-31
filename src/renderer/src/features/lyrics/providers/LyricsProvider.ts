import type {LyricsCandidate, ProviderLyricsPayload, TrackLyricsQuery} from '../domain/types';

export interface LyricsProvider {
    readonly id: string;
    readonly displayName: string;
    readonly manualOnly?: boolean;
    readonly usingCache?: boolean;

    search(query: TrackLyricsQuery, signal: AbortSignal, refresh?: boolean): Promise<LyricsCandidate[]>;
    fetch(candidate: LyricsCandidate, signal: AbortSignal): Promise<ProviderLyricsPayload>;
}
