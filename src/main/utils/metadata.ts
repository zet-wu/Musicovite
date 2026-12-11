/**
 * 音频元数据处理工具模块
 * 提供音频文件元数据解析、扩展标签提取与内嵌歌词提取等功能
 */

import * as path from 'path';
import * as mm from 'music-metadata';
import {fixStringEncoding} from './string';
import type {
    TrackCredits,
    TrackMetadata,
    VocalType,
    VocalTypeOverride,
    VocalTypeSource
} from '../types/global';

/**
 * 同步歌词时间戳
 */
interface LyricsTimestamp {
    time: number;
    text: string;
}

/**
 * 同步歌词对象
 */
interface SynchronizedLyrics {
    timestamps: LyricsTimestamp[];
    text: string;
}

/**
 * 内嵌歌词对象
 */
export interface EmbeddedLyrics {
    type: 'USLT' | 'SYLT' | 'TXXX';
    format: string;
    language?: string;
    description?: string;
    text: string;
    timestamps?: LyricsTimestamp[];
    synchronized: boolean;
}

/**
 * 网络文件适配器接口
 */
interface NetworkFileAdapter {
    isNetworkPath(filePath: string): boolean;

    readFile(filePath: string): Promise<Buffer>;
}

/**
 * 元数据解析选项
 */
export interface ParseMetadataOptions {
    skipCover?: boolean;
    skipLyrics?: boolean;
}

/**
 * 扩展元数据解析结果
 */
export interface ExtendedMetadataFields {
    artists: string[];
    credits: TrackCredits;
    language?: string;
    vocalTypeTag?: VocalTypeOverride;
    vocalType: VocalType;
    vocalTypeSource: VocalTypeSource;
}

/**
 * 规范化人声/纯音乐标签值（仅接受 vocal / instrumental，大小写不敏感）
 */
export function normalizeVocalTypeTag(value: unknown): VocalTypeOverride | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === 'vocal' || normalized === 'instrumental') {
        return normalized;
    }
    return undefined;
}

/**
 * 规范化语言代码（ISO 639-3 小写）
 */
export function normalizeLanguageCode(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    return normalized || undefined;
}

/**
 * 按优先级判定最终人声/纯音乐分类：
 * 手动覆写 > VOCAL_TYPE 自定义标签 > LANGUAGE=zxx（视为 instrumental） > unknown
 */
export function resolveVocalType(
    vocalTypeTag?: VocalTypeOverride,
    language?: string,
    manualOverride?: VocalTypeOverride
): {vocalType: VocalType; vocalTypeSource: VocalTypeSource} {
    const normalizedOverride = normalizeVocalTypeTag(manualOverride);
    if (normalizedOverride) {
        return {vocalType: normalizedOverride, vocalTypeSource: 'manual'};
    }
    const normalizedTag = normalizeVocalTypeTag(vocalTypeTag);
    if (normalizedTag) {
        return {vocalType: normalizedTag, vocalTypeSource: 'tag'};
    }
    if (normalizeLanguageCode(language) === 'zxx') {
        return {vocalType: 'instrumental', vocalTypeSource: 'language'};
    }
    return {vocalType: 'unknown', vocalTypeSource: 'unknown'};
}

/**
 * 收集字符串值并去重（保留原始顺序）
 */
function pushUniqueStrings(target: string[], seen: Set<string>, value: unknown): void {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
        for (const item of value) {
            pushUniqueStrings(target, seen, item);
        }
        return;
    }
    if (typeof value === 'string') {
        const fixed = fixStringEncoding(value).trim();
        if (fixed && !seen.has(fixed)) {
            seen.add(fixed);
            target.push(fixed);
        }
        return;
    }
    if (typeof value === 'object' && typeof (value as any).text === 'string') {
        pushUniqueStrings(target, seen, (value as any).text);
    }
}

/**
 * 解析 MP4 freeform 标签名（如 ----:com.apple.iTunes:ARTISTS -> ARTISTS）
 */
function extractFreeformName(tagId: string): string | null {
    const match = tagId.match(/^----:[^:]+:(.+)$/i);
    return match ? match[1].trim() : null;
}

/**
 * 提取 ID3 TIPL/IPLS 角色映射条目
 */
function extractTiplRoleValues(value: unknown, targetRoles: Set<string>, target: string[], seen: Set<string>): void {
    if (!value) return;
    if (typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.key === 'string' && 'value' in record) {
            if (targetRoles.has(record.key.trim().toLowerCase())) {
                pushUniqueStrings(target, seen, record.value);
            }
            return;
        }
        for (const [role, person] of Object.entries(record)) {
            if (targetRoles.has(role.trim().toLowerCase())) {
                pushUniqueStrings(target, seen, person);
            }
        }
        return;
    }
    if (Array.isArray(value)) {
        // 兼容形如 ['arranger', '藤間仁', 'mix', '近藤久芳'] 或 [['arranger', '藤間仁']]
        if (value.length > 0 && Array.isArray(value[0])) {
            for (const pair of value) {
                if (Array.isArray(pair) && pair.length >= 2 && typeof pair[0] === 'string') {
                    if (targetRoles.has(pair[0].trim().toLowerCase())) {
                        pushUniqueStrings(target, seen, pair[1]);
                    }
                }
            }
            return;
        }
        for (let i = 0; i + 1 < value.length; i += 2) {
            if (typeof value[i] === 'string' && targetRoles.has(value[i].trim().toLowerCase())) {
                pushUniqueStrings(target, seen, value[i + 1]);
            }
        }
    }
}

/**
 * 从 music-metadata 解析结果中统一提取四类扩展元数据
 */
export function extractExtendedMetadata(
    metadata: mm.IAudioMetadata,
    displayArtist: string
): ExtendedMetadataFields {
    const explicitArtists: string[] = [];
    const explicitArtistsSeen = new Set<string>();

    const composer: string[] = [];
    const composerSeen = new Set<string>();
    const lyricist: string[] = [];
    const lyricistSeen = new Set<string>();
    const arranger: string[] = [];
    const arrangerSeen = new Set<string>();
    const mixer: string[] = [];
    const mixerSeen = new Set<string>();

    let language: string | undefined = normalizeLanguageCode(metadata.common?.language);
    let vocalTypeTag: VocalTypeOverride | undefined;

    // 先收集 common 中的标准字段
    pushUniqueStrings(composer, composerSeen, metadata.common?.composer);
    pushUniqueStrings(lyricist, lyricistSeen, metadata.common?.lyricist);
    pushUniqueStrings(mixer, mixerSeen, (metadata.common as any)?.mixer);

    const nativeGroups = metadata.native ? Object.values(metadata.native) : [];
    for (const tags of nativeGroups) {
        if (!Array.isArray(tags)) continue;
        for (const tag of tags) {
            if (!tag || typeof tag.id !== 'string') continue;
            const rawId = tag.id;
            const upperId = rawId.toUpperCase();
            const freeformName = extractFreeformName(rawId);
            const upperFreeform = freeformName ? freeformName.toUpperCase() : null;

            // ID3 TXXX 自定义帧处理（兼容 {id: 'TXXX', value: {description, text}} 与 {id: 'TXXX:DESC', value} 两种形态）
            if (
                (upperId === 'TXXX' && tag.value && typeof tag.value === 'object') ||
                upperId.startsWith('TXXX:')
            ) {
                const desc = upperId.startsWith('TXXX:')
                    ? upperId.slice('TXXX:'.length).trim()
                    : String((tag.value as any).description ?? '').trim().toUpperCase();
                const textVal = upperId.startsWith('TXXX:')
                    ? tag.value
                    : (tag.value as any).text;
                if (desc === 'ARTISTS') {
                    pushUniqueStrings(explicitArtists, explicitArtistsSeen, textVal);
                } else if (desc === 'COMPOSER') {
                    pushUniqueStrings(composer, composerSeen, textVal);
                } else if (desc === 'LYRICIST') {
                    pushUniqueStrings(lyricist, lyricistSeen, textVal);
                } else if (desc === 'ARRANGER') {
                    pushUniqueStrings(arranger, arrangerSeen, textVal);
                } else if (desc === 'MIXER') {
                    pushUniqueStrings(mixer, mixerSeen, textVal);
                } else if (desc === 'LANGUAGE' && !language) {
                    const candidate = Array.isArray(textVal) ? textVal[0] : textVal;
                    language = normalizeLanguageCode(candidate);
                } else if (desc === 'VOCAL_TYPE' && !vocalTypeTag) {
                    const candidate = Array.isArray(textVal) ? textVal[0] : textVal;
                    vocalTypeTag = normalizeVocalTypeTag(candidate);
                }
                continue;
            }

            // ID3 TIPL / IPLS 参与人员帧（arranger / mix）
            if (upperId === 'TIPL' || upperId === 'IPLS') {
                extractTiplRoleValues(tag.value, new Set(['arranger']), arranger, arrangerSeen);
                extractTiplRoleValues(tag.value, new Set(['mix', 'mixer']), mixer, mixerSeen);
                continue;
            }

            // 多值 ARTISTS
            if (upperId === 'ARTISTS' || upperFreeform === 'ARTISTS') {
                pushUniqueStrings(explicitArtists, explicitArtistsSeen, tag.value);
                continue;
            }

            // 作曲
            if (rawId === '©wrt' || upperId === 'COMPOSER' || upperId === 'TCOM' || upperFreeform === 'COMPOSER') {
                pushUniqueStrings(composer, composerSeen, tag.value);
                continue;
            }

            // 作词
            if (upperId === 'LYRICIST' || upperId === 'TEXT' || upperFreeform === 'LYRICIST') {
                pushUniqueStrings(lyricist, lyricistSeen, tag.value);
                continue;
            }

            // 编曲（兼容 Picard M4A 小写 arranger）
            if (upperId === 'ARRANGER' || upperFreeform === 'ARRANGER') {
                pushUniqueStrings(arranger, arrangerSeen, tag.value);
                continue;
            }

            // 混音
            if (upperId === 'MIXER' || upperFreeform === 'MIXER') {
                pushUniqueStrings(mixer, mixerSeen, tag.value);
                continue;
            }

            // 语言
            if ((upperId === 'LANGUAGE' || upperId === 'TLAN' || upperFreeform === 'LANGUAGE') && !language) {
                const candidate = Array.isArray(tag.value) ? tag.value[0] : tag.value;
                language = normalizeLanguageCode(candidate);
                continue;
            }

            // 人声/纯音乐自定义标签（大小写不敏感）
            if ((upperId === 'VOCAL_TYPE' || upperFreeform === 'VOCAL_TYPE') && !vocalTypeTag) {
                const candidate = Array.isArray(tag.value) ? tag.value[0] : tag.value;
                vocalTypeTag = normalizeVocalTypeTag(candidate);
            }
        }
    }

    // 演唱者归一化：优先显式 ARTISTS；其次多值 common.artists；最后回退 displayArtist
    let artists: string[];
    if (explicitArtists.length > 0) {
        artists = explicitArtists;
    } else if (Array.isArray(metadata.common?.artists) && metadata.common.artists.length > 1) {
        const fallbackArtists: string[] = [];
        const fallbackSeen = new Set<string>();
        pushUniqueStrings(fallbackArtists, fallbackSeen, metadata.common.artists);
        artists = fallbackArtists.length > 0 ? fallbackArtists : (displayArtist ? [displayArtist] : []);
    } else {
        artists = displayArtist ? [displayArtist] : [];
    }

    const {vocalType, vocalTypeSource} = resolveVocalType(vocalTypeTag, language);

    return {
        artists,
        credits: {
            composer,
            lyricist,
            arranger,
            mixer
        },
        language,
        vocalTypeTag,
        vocalType,
        vocalTypeSource
    };
}

/**
 * 判断是否为歌词标签
 * @param tagId - 标签ID
 * @param format - 音频格式
 * @returns 是否为歌词标签
 */
function isLyricsTag(tagId: string, format: string): boolean {
    const lyricsTagIds = [
        'USLT', 'LYRICS', 'UNSYNCED LYRICS', 'UNSYNCEDLYRICS',
        'SYLT', 'SYNCHRONIZED LYRICS', 'SYNCEDLYRICS',
        'TXXX', '©LYR', 'LYR'
    ];

    // 对于Vorbis Comments格式，还要检查其他可能的标签
    if (format === 'vorbis') {
        lyricsTagIds.push('LYRICS', 'UNSYNCEDLYRICS', 'SYNCEDLYRICS');
    }

    // 对于APE格式
    if (format === 'APEv2') {
        lyricsTagIds.push('Lyrics', 'LYRICS');
    }

    return lyricsTagIds.includes(tagId);
}

/**
 * 提取歌词文本内容
 * @param value - 歌词值
 * @returns 提取的歌词文本
 */
function extractLyricsText(value: any): string | null {
    if (!value) {
        return null;
    }

    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed || null;
    }

    if (typeof value === 'object') {
        if (value.text && typeof value.text === 'string') {
            const trimmed = value.text.trim();
            return trimmed || null;
        }

        if (value.lyrics && typeof value.lyrics === 'string') {
            const trimmed = value.lyrics.trim();
            return trimmed || null;
        }

        const possibleKeys = ['lyric', 'content', 'data', 'value'];
        for (const key of possibleKeys) {
            if (value[key] && typeof value[key] === 'string') {
                const trimmed = value[key].trim();
                return trimmed || null;
            }
        }

        if (Array.isArray(value) && value.length > 0) {
            for (const item of value) {
                if (typeof item === 'string') {
                    const trimmed = item.trim();
                    return trimmed || null;
                } else if (typeof item === 'object' && item.text) {
                    const trimmed = item.text.trim();
                    return trimmed || null;
                }
            }
        }
    }

    return null;
}

/**
 * 提取同步歌词
 * @param value - 同步歌词值
 * @returns 同步歌词对象或null
 */
function extractSynchronizedLyrics(value: any): SynchronizedLyrics | null {
    console.log('🔍 提取同步歌词:', {
        type: typeof value,
        isArray: Array.isArray(value),
        keys: typeof value === 'object' && value ? Object.keys(value) : null
    });

    if (!value || typeof value !== 'object') {
        console.log('🔍 同步歌词值无效');
        return null;
    }

    try {
        let timestamps: LyricsTimestamp[] = [];
        let text = '';

        if (Array.isArray(value.synchronizedText)) {
            // 标准SYLT格式
            console.log(`🔍 标准SYLT格式，同步文本数量: ${value.synchronizedText.length}`);
            for (const item of value.synchronizedText) {
                console.log('🔍 SYLT项目:', {text: item.text, timeStamp: item.timeStamp});
                if (item.text && typeof item.timeStamp === 'number') {
                    timestamps.push({
                        time: item.timeStamp / 1000, // 转换为秒
                        text: item.text.trim()
                    });
                    text += item.text.trim() + '\n';
                }
            }
        } else if (value.text && value.timeStamps) {
            // 其他可能的格式
            console.log('🔍 文本+时间戳格式');
            const textLines = value.text.split('\n');
            const timeStamps = Array.isArray(value.timeStamps) ? value.timeStamps : [];

            console.log(`🔍 文本行数: ${textLines.length}, 时间戳数: ${timeStamps.length}`);

            for (let i = 0; i < Math.min(textLines.length, timeStamps.length); i++) {
                if (textLines[i].trim() && typeof timeStamps[i] === 'number') {
                    timestamps.push({
                        time: timeStamps[i] / 1000,
                        text: textLines[i].trim()
                    });
                }
            }
            text = value.text;
        } else if (Array.isArray(value)) {
            // 有些格式可能直接是数组
            console.log(`🔍 数组格式，长度: ${value.length}`);
            for (const item of value) {
                if (item && typeof item === 'object' && item.text && typeof item.time === 'number') {
                    timestamps.push({
                        time: item.time / 1000,
                        text: item.text.trim()
                    });
                    text += item.text.trim() + '\n';
                }
            }
        } else {
            // 尝试其他可能的属性名
            console.log('🔍 检查其他可能的同步歌词格式');
            const possibleKeys = ['lyrics', 'lines', 'entries', 'items'];
            for (const key of possibleKeys) {
                if (Array.isArray(value[key])) {
                    console.log(`🔍 找到${key}数组，长度: ${value[key].length}`);
                    for (const item of value[key]) {
                        if (item && typeof item === 'object') {
                            const timeKey = item.time !== undefined ? 'time' :
                                item.timestamp !== undefined ? 'timestamp' :
                                    item.timeStamp !== undefined ? 'timeStamp' : null;
                            const textKey = item.text !== undefined ? 'text' :
                                item.lyric !== undefined ? 'lyric' :
                                    item.content !== undefined ? 'content' : null;

                            if (timeKey && textKey && typeof item[timeKey] === 'number' && typeof item[textKey] === 'string') {
                                timestamps.push({
                                    time: item[timeKey] / 1000,
                                    text: item[textKey].trim()
                                });
                                text += item[textKey].trim() + '\n';
                            }
                        }
                    }
                    break;
                }
            }
        }

        console.log(`🔍 提取到 ${timestamps.length} 个时间戳`);
        if (timestamps.length > 0) {
            const sortedTimestamps = timestamps.sort((a, b) => a.time - b.time);
            console.log(`🔍 同步歌词时间范围: ${sortedTimestamps[0].time}s - ${sortedTimestamps[sortedTimestamps.length - 1].time}s`);
            return {
                timestamps: sortedTimestamps,
                text: text.trim()
            };
        }
    } catch (error) {
        console.error(`❌ 解析同步歌词失败: ${(error as Error).message}`, error);
    }

    console.log('🔍 未找到有效的同步歌词');
    return null;
}

/**
 * 提取内嵌歌词函数
 * @param metadata - 音频元数据对象
 * @returns 内嵌歌词对象或null
 */
export function extractEmbeddedLyrics(metadata: mm.IAudioMetadata): EmbeddedLyrics | null {
    return extractAllEmbeddedLyrics(metadata).find(item => item.text.trim()) ?? null;
}

export function extractAllEmbeddedLyrics(metadata: mm.IAudioMetadata): (EmbeddedLyrics & {candidateId: string})[] {
    if (!metadata || !metadata.native) {
        return [];
    }

    const results: (EmbeddedLyrics & {candidateId: string})[] = [];
    const occurrences = new Map<string, number>();

    for (const [format, tags] of Object.entries(metadata.native)) {
        if (!Array.isArray(tags)) continue;

        for (const tag of tags) {
            let embeddedLyrics: EmbeddedLyrics | null = null;
            const tagId = tag.id ? tag.id.toUpperCase() : '';

            if (isLyricsTag(tagId, format)) {
                if (tagId === 'USLT' || tagId === 'LYRICS' || tagId === 'UNSYNCED LYRICS' ||
                    tagId === 'UNSYNCEDLYRICS' || tagId === '©LYR' || tagId === 'LYR') {
                    const lyricsText = extractLyricsText(tag.value);
                    if (lyricsText) {
                        embeddedLyrics = {
                            type: 'USLT',
                            format: format,
                            language: (tag.value as any)?.language || 'unknown',
                            description: (tag.value as any)?.description || '',
                            text: lyricsText,
                            synchronized: false
                        };
                    }
                } else if (tagId === 'SYLT' || tagId === 'SYNCHRONIZED LYRICS' || tagId === 'SYNCEDLYRICS') {
                    const syncLyrics = extractSynchronizedLyrics(tag.value);
                    if (syncLyrics) {
                        embeddedLyrics = {
                            type: 'SYLT',
                            format: format,
                            language: (tag.value as any)?.language || 'unknown',
                            description: (tag.value as any)?.description || '',
                            text: syncLyrics.text,
                            timestamps: syncLyrics.timestamps,
                            synchronized: true
                        };
                    }
                } else if (tagId === 'TXXX' && (tag.value as any)?.description) {
                    const desc = (tag.value as any).description.toUpperCase();
                    if (desc.includes('LYRIC') || desc.includes('歌词') || desc.includes('LYRICS')) {
                        const lyricsText = (tag.value as any).text;
                        if (lyricsText && typeof lyricsText === 'string' && lyricsText.trim()) {
                            embeddedLyrics = {
                                type: 'TXXX',
                                format: format,
                                description: (tag.value as any).description,
                                text: lyricsText.trim(),
                                synchronized: false
                            };
                        }
                    }
                }
            }
            if (!embeddedLyrics && isLyricsTag(tagId, format)
                && (tagId !== 'TXXX' || /LYRIC|歌词/i.test(String((tag.value as any)?.description ?? '')))) {
                embeddedLyrics = {
                    type: tagId === 'TXXX' ? 'TXXX' : tagId === 'SYLT' ? 'SYLT' : 'USLT',
                    format, text: '', synchronized: false,
                    language: (tag.value as any)?.language || 'unknown',
                    description: (tag.value as any)?.description || ''
                };
            }
            if (embeddedLyrics) {
                const key = JSON.stringify([format, tag.id, embeddedLyrics.language, embeddedLyrics.description]);
                const ordinal = occurrences.get(key) ?? 0;
                occurrences.set(key, ordinal + 1);
                results.push({...embeddedLyrics, candidateId: 'tag:' + key + ':' + ordinal});
            }
        }
    }

    return results;
}

/**
 * 根据文件扩展名获取MIME类型
 * @param filePath - 文件路径
 * @returns MIME类型
 */
export function getMimeTypeFromExtension(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes: Record<string, string> = {
        '.mp3': 'audio/mpeg',
        '.flac': 'audio/flac',
        '.wav': 'audio/wav',
        '.ogg': 'audio/ogg',
        '.opus': 'audio/opus',
        '.m4a': 'audio/mp4',
        '.mp4': 'audio/mp4',
        '.aac': 'audio/aac',
        '.wma': 'audio/x-ms-wma',
        '.ape': 'audio/ape'
    };
    return mimeTypes[ext] || 'audio/mpeg';
}

/**
 * 全局元数据解析函数
 * @param filePath - 音频文件路径
 * @param networkFileAdapter - 网络文件适配器
 * @param options - 解析选项
 * @returns 解析后的元数据对象
 */
export async function parseMetadata(
    filePath: string,
    networkFileAdapter: NetworkFileAdapter | null = null,
    options: ParseMetadataOptions = {}
): Promise<TrackMetadata> {
    const {skipCover = false, skipLyrics = false} = options;
    try {
        let metadata: mm.IAudioMetadata;
        const parseOptions: mm.IOptions = {
            skipCovers: skipCover,
            skipPostHeaders: skipLyrics
        };

        if (networkFileAdapter && networkFileAdapter.isNetworkPath(filePath)) {
            const buffer = await networkFileAdapter.readFile(filePath);
            metadata = await mm.parseBuffer(buffer, {
                mimeType: getMimeTypeFromExtension(filePath),
                size: buffer.length,
                ...parseOptions
            });
        } else {
            metadata = await mm.parseFile(filePath, parseOptions);
        }

        if (!metadata) {
            throw new Error('无法解析音频文件元数据');
        }

        // 提取基本信息并修复编码
        const title = fixStringEncoding(metadata.common.title || path.basename(filePath, path.extname(filePath)));
        const artist = fixStringEncoding(metadata.common.artist || metadata.common.albumartist || '');
        const album = fixStringEncoding(metadata.common.album || '');
        const albumArtist = metadata.common.albumartist ? fixStringEncoding(metadata.common.albumartist) : undefined;
        const duration = metadata.format.duration || 0;
        const bitrate = metadata.format.bitrate || 0;
        const sampleRate = metadata.format.sampleRate || 0;
        const year = metadata.common.year || undefined;
        const genre = metadata.common.genre ? metadata.common.genre.map(g => fixStringEncoding(g)) : [];

        const track = metadata.common.track?.no ?? undefined;
        const disc = metadata.common.disk?.no ?? undefined;

        // 提取四类扩展元数据（演唱者归一化、创作者多角色、语言、人声分类）
        const extended = extractExtendedMetadata(metadata, artist);

        // 提取专辑封面
        let cover: { format: string; data: Buffer } | undefined;
        if (!skipCover && metadata.common.picture && metadata.common.picture.length > 0) {
            const picture = metadata.common.picture[0];
            cover = {
                format: picture.format,
                data: Buffer.from(picture.data)
            };
        }

        // 提取内嵌歌词
        let embeddedLyrics: EmbeddedLyrics | null = null;
        if (!skipLyrics) {
            try {
                embeddedLyrics = extractEmbeddedLyrics(metadata);
                if (embeddedLyrics) {
                    console.log(`🎵 发现内嵌歌词: ${embeddedLyrics.type} 格式`);
                }
            } catch (error) {
                console.warn(`⚠️ 提取内嵌歌词失败: ${(error as Error).message}`);
            }
        }

        return {
            title,
            artist,
            artists: extended.artists,
            album,
            albumArtist,
            duration,
            bitrate,
            sampleRate,
            year,
            genre,
            trackNumber: track,
            diskNumber: disc,
            credits: extended.credits,
            language: extended.language,
            vocalTypeTag: extended.vocalTypeTag,
            vocalType: extended.vocalType,
            vocalTypeSource: extended.vocalTypeSource,
            cover,
            embeddedLyrics
        };
    } catch (error) {
        console.error(`❌ 解析元数据失败: ${filePath}`, error);
        throw error;
    }
}
