import {beforeEach, describe, expect, it} from 'vitest';
import type {Track} from '@api/types/library';
import {
    extractExtendedMetadata,
    normalizeLanguageCode,
    normalizeVocalTypeTag,
    resolveVocalType
} from '../../../main/utils/metadata';
import {LibraryPageDataService} from '@/features/library/service/LibraryPageDataService';
import {LibraryFilterService} from '@/features/library/service/LibraryFilterService';
import {getLocalizedLanguageName} from '@/shared/metadata/languageLabels';
import {setLocalePreference} from '@/shared/i18n';

function createTrack(overrides: Partial<Track> = {}): Track {
    return {
        fileId: overrides.fileId || `id-${Math.random().toString(36).slice(2)}`,
        filePath: overrides.filePath || `/music/${overrides.title || 'track'}.m4a`,
        fileName: overrides.fileName || `${overrides.title || 'track'}.m4a`,
        title: overrides.title || 'Untitled',
        artist: overrides.artist || 'Unknown Artist',
        album: overrides.album || 'Unknown Album',
        duration: overrides.duration ?? 210,
        ...overrides
    };
}

describe('扩展元数据解析与 vocalType 判定优先级', () => {
    it('按 手动覆写 > VOCAL_TYPE > LANGUAGE=zxx > unknown 严格判定', () => {
        expect(resolveVocalType('instrumental', 'zxx', 'vocal'))
            .toEqual({vocalType: 'vocal', vocalTypeSource: 'manual'});

        expect(resolveVocalType('instrumental', 'jpn', undefined))
            .toEqual({vocalType: 'instrumental', vocalTypeSource: 'tag'});

        expect(resolveVocalType(undefined, 'zxx', undefined))
            .toEqual({vocalType: 'instrumental', vocalTypeSource: 'language'});

        expect(resolveVocalType(undefined, 'jpn', undefined))
            .toEqual({vocalType: 'unknown', vocalTypeSource: 'unknown'});
    });

    it('VOCAL_TYPE 标签大小写不敏感且忽略非法值', () => {
        expect(normalizeVocalTypeTag('VOCAL')).toBe('vocal');
        expect(normalizeVocalTypeTag(' Instrumental ')).toBe('instrumental');
        expect(normalizeVocalTypeTag('karaoke')).toBeUndefined();
        expect(normalizeVocalTypeTag('')).toBeUndefined();
    });

    it('LANGUAGE 代码归一化为小写', () => {
        expect(normalizeLanguageCode('JPN')).toBe('jpn');
        expect(normalizeLanguageCode(' zxx ')).toBe('zxx');
        expect(normalizeLanguageCode('')).toBeUndefined();
    });

    it('兼容 MP4 iTunes 自由标签（含小写 arranger）与多值 ARTISTS', () => {
        const extracted = extractExtendedMetadata(
            {
                common: {
                    artist: '立花響×風鳴翼(CV:悠木碧×水樹奈々)',
                    artists: ['立花響', '風鳴翼', '悠木碧', '水樹奈々'],
                    composer: ['上松範康'],
                    lyricist: ['上松範康'],
                    mixer: ['近藤久芳'],
                    language: 'jpn'
                },
                native: {
                    iTunes: [
                        {id: '----:com.apple.iTunes:arranger', value: '藤間仁'},
                        {id: '----:com.apple.iTunes:VOCAL_TYPE', value: 'VOCAL'}
                    ]
                },
                format: {},
                quality: {warnings: []}
            } as any,
            '立花響×風鳴翼(CV:悠木碧×水樹奈々)'
        );

        expect(extracted.artists).toEqual(['立花響', '風鳴翼', '悠木碧', '水樹奈々']);
        expect(extracted.credits).toEqual({
            composer: ['上松範康'],
            lyricist: ['上松範康'],
            arranger: ['藤間仁'],
            mixer: ['近藤久芳']
        });
        expect(extracted.language).toBe('jpn');
        expect(extracted.vocalTypeTag).toBe('vocal');
        expect(extracted.vocalType).toBe('vocal');
        expect(extracted.vocalTypeSource).toBe('tag');
    });

    it('兼容 ID3v2 TIPL（arranger / mix）、TCOM、TEXT、TLAN 与 TXXX:VOCAL_TYPE', () => {
        const extracted = extractExtendedMetadata(
            {
                common: {},
                native: {
                    'ID3v2.4': [
                        {id: 'TXXX:ARTISTS', value: '歌手A'},
                        {id: 'TXXX:ARTISTS', value: '歌手B'},
                        {id: 'TCOM', value: '作曲甲'},
                        {id: 'TEXT', value: '作词乙'},
                        {id: 'TIPL', value: {arranger: ['编曲丙'], mix: ['混音丁']}},
                        {id: 'TLAN', value: 'zxx'},
                        {id: 'TXXX:VOCAL_TYPE', value: 'instrumental'}
                    ]
                },
                format: {},
                quality: {warnings: []}
            } as any,
            '歌手A & 歌手B'
        );

        expect(extracted.artists).toEqual(['歌手A', '歌手B']);
        expect(extracted.credits).toEqual({
            composer: ['作曲甲'],
            lyricist: ['作词乙'],
            arranger: ['编曲丙'],
            mixer: ['混音丁']
        });
        expect(extracted.language).toBe('zxx');
        expect(extracted.vocalType).toBe('instrumental');
        expect(extracted.vocalTypeSource).toBe('tag');
    });
});

describe('演唱者归一化与制作人多角色聚合', () => {
    const pageDataService = new LibraryPageDataService();

    it('星河列表优先按 ARTISTS 聚合，缺失时回退至 artist', () => {
        const tracks = [
            createTrack({
                title: 'RADIANT FORCE',
                artist: '立花響×風鳴翼(CV:悠木碧×水樹奈々)',
                artists: ['立花響', '風鳴翼', '悠木碧', '水樹奈々']
            }),
            createTrack({
                title: 'Solo Track',
                artist: '水樹奈々'
            })
        ];

        const artists = pageDataService.buildArtists(tracks);
        const mizuki = artists.find(a => a.name === '水樹奈々');
        const hibiki = artists.find(a => a.name === '立花響');
        const combined = artists.find(a => a.name.includes('×'));

        expect(mizuki?.tracks).toHaveLength(2);
        expect(hibiki?.tracks).toHaveLength(1);
        expect(combined).toBeUndefined();
    });

    it('制作人列表按已选角色筛选，且详情曲目仅包含匹配所选角色的歌曲', () => {
        const tracks = [
            createTrack({
                title: 'Track 1',
                credits: {
                    composer: ['上松範康'],
                    lyricist: ['上松範康'],
                    arranger: ['藤間仁'],
                    mixer: ['近藤久芳']
                }
            }),
            createTrack({
                title: 'Track 2',
                credits: {
                    composer: ['藤間仁'],
                    arranger: ['藤間仁']
                }
            })
        ];

        // 仅筛选“作曲”角色：上松範康 1 首、藤間仁 1 首（仅 Track 2）、近藤久芳不出现
        const composerOnly = pageDataService.buildCreators(tracks, ['composer']);
        expect(composerOnly.map(c => c.name).sort()).toEqual(['上松範康', '藤間仁'].sort());
        const fujimaAsComposer = composerOnly.find(c => c.name === '藤間仁');
        expect(fujimaAsComposer?.tracks.map(t => t.title)).toEqual(['Track 2']);
        expect(fujimaAsComposer?.roles).toEqual(['composer']);

        // 筛选“作曲 + 编曲”：藤間仁应包含 Track 1 与 Track 2（去重）
        const composerAndArranger = pageDataService.buildCreators(tracks, ['composer', 'arranger']);
        const fujimaBoth = composerAndArranger.find(c => c.name === '藤間仁');
        expect(fujimaBoth?.tracks.map(t => t.title).sort()).toEqual(['Track 1', 'Track 2']);
        expect(fujimaBoth?.roles.sort()).toEqual(['arranger', 'composer']);
    });
});

describe('LibraryFilterService 搜索范围持久化与跨页交集筛选', () => {
    const store = new Map<string, string>();
    beforeEach(() => {
        store.clear();
        Object.defineProperty(globalThis, 'window', {configurable: true, value: {}});
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            value: {
                getItem: (key: string) => store.has(key) ? store.get(key)! : null,
                setItem: (key: string, value: string) => { store.set(key, String(value)); },
                removeItem: (key: string) => { store.delete(key); },
                clear: () => { store.clear(); }
            }
        });
    });

    it('搜索范围永久持久化到 localStorage，且按所选字段执行交集过滤', () => {
        const service1 = new LibraryFilterService();
        service1.setSearchFields(['composer']);

        // 模拟重新启动后读取持久化范围
        const service2 = new LibraryFilterService();
        expect(service2.getSearchFields()).toEqual(['composer']);

        const tracks = [
            createTrack({
                title: 'RADIANT FORCE',
                artist: '水樹奈々',
                credits: {composer: ['上松範康'], arranger: ['藤間仁']},
                language: 'jpn',
                vocalType: 'vocal'
            }),
            createTrack({
                title: 'RADIANT FORCE (Off Vocal)',
                artist: '水樹奈々',
                credits: {composer: ['上松範康'], arranger: ['藤間仁']},
                language: 'zxx',
                vocalType: 'instrumental'
            })
        ];

        // 搜索范围限定为 composer 时，搜标题“RADIANT”不命中，搜“上松”命中
        expect(service2.filterTracks(tracks, 'RADIANT')).toHaveLength(0);
        expect(service2.filterTracks(tracks, '上松')).toHaveLength(2);

        // 叠加人声/纯音乐筛选 + 语言筛选，取交集
        service2.toggleVocalType('instrumental');
        service2.toggleLanguage('zxx');
        const filtered = service2.filterTracks(tracks, '上松');
        expect(filtered).toHaveLength(1);
        expect(filtered[0].title).toBe('RADIANT FORCE (Off Vocal)');
        expect(service2.getActiveFilterCount()).toBe(2);
    });

    it('语言代码本地化：zxx 展示为“无语言”，qaa 展示为“人造语言”', async () => {
        await setLocalePreference('zh-CN');
        expect(getLocalizedLanguageName('zxx')).toBe('无语言');
        expect(getLocalizedLanguageName('qaa')).toBe('人造语言');
        expect(getLocalizedLanguageName('jpn')).not.toBe('JPN');

        await setLocalePreference('zh-TW');
        expect(getLocalizedLanguageName('zxx')).toBe('無語言');
        expect(getLocalizedLanguageName('qaa')).toBe('人造語言');

        await setLocalePreference('en');
        expect(getLocalizedLanguageName('zxx')).toBe('No linguistic content');
        expect(getLocalizedLanguageName('qaa')).toBe('Constructed language');
        await setLocalePreference('zh-CN');
    });
});
