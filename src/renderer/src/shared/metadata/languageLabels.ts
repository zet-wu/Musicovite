import {getLocale, t} from '@/shared/i18n';

/**
 * ISO 639-3 / 639-2(B) 到 BCP 47 语言标签映射表（便于 Intl.DisplayNames 准确本地化）
 */
const ISO639_3_TO_BCP47: Record<string, string> = {
    jpn: 'ja',
    eng: 'en',
    zho: 'zh',
    chi: 'zh',
    cmn: 'zh',
    yue: 'yue',
    kor: 'ko',
    fra: 'fr',
    fre: 'fr',
    deu: 'de',
    ger: 'de',
    spa: 'es',
    ita: 'it',
    por: 'pt',
    rus: 'ru',
    ara: 'ar',
    hin: 'hi',
    tha: 'th',
    vie: 'vi',
    ind: 'id',
    msa: 'ms',
    may: 'ms',
    nld: 'nl',
    dut: 'nl',
    swe: 'sv',
    nor: 'no',
    dan: 'da',
    fin: 'fi',
    pol: 'pl',
    tur: 'tr',
    ell: 'el',
    gre: 'el',
    heb: 'he',
    ukr: 'uk',
    ces: 'cs',
    cze: 'cs',
    hun: 'hu',
    ron: 'ro',
    rum: 'ro',
    lat: 'la',
    tgl: 'tl',
    fil: 'fil',
    mul: 'mul'
};

/**
 * 常用语言选项列表（供元数据编辑弹窗快速选择）
 */
export const COMMON_LANGUAGE_CODES: readonly string[] = [
    'jpn',
    'zho',
    'eng',
    'kor',
    'zxx',
    'qaa',
    'yue',
    'fra',
    'deu',
    'spa',
    'ita',
    'rus',
    'lat',
    'mul'
];

const displayNamesCache = new Map<string, Intl.DisplayNames | null>();

function getDisplayNames(locale: string): Intl.DisplayNames | null {
    if (displayNamesCache.has(locale)) {
        return displayNamesCache.get(locale) ?? null;
    }
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
            const dn = new Intl.DisplayNames([locale], {type: 'language'});
            displayNamesCache.set(locale, dn);
            return dn;
        }
    } catch {
    }
    displayNamesCache.set(locale, null);
    return null;
}

/**
 * 将 ISO 639-3 / 639-1 语言代码转换为纯本地化名称（不附带原始代码）
 * zxx 保留并展示为本地化的“无语言”
 */
export function getLocalizedLanguageName(code: string | null | undefined): string {
    const normalized = String(code || '').trim().toLowerCase();
    if (!normalized) return '';
    if (normalized === 'zxx') {
        return t('messages:languageNoLinguistic');
    }
    if (normalized === 'qaa') {
        return t('messages:languageConstructed');
    }
    if (normalized === 'und') {
        return t('messages:languageUndetermined');
    }
    if (normalized === 'mul') {
        return t('messages:languageMultiple');
    }

    const locale = getLocale();
    const dn = getDisplayNames(locale);
    const bcp47 = ISO639_3_TO_BCP47[normalized] || normalized;

    if (dn) {
        try {
            const localized = dn.of(bcp47);
            if (localized && localized.toLowerCase() !== bcp47.toLowerCase()) {
                return localized;
            }
            if (bcp47 !== normalized) {
                const fallbackLocalized = dn.of(normalized);
                if (fallbackLocalized && fallbackLocalized.toLowerCase() !== normalized) {
                    return fallbackLocalized;
                }
            }
        } catch {
        }
    }

    return normalized.toUpperCase();
}
