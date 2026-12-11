import {t, setLocalizedText} from '@/shared/i18n';

/**
 * 编辑歌曲信息对话框组件
 */

import {Component} from "@ui/base/Component";
import type {VocalTypeOverride} from "@api/types/library";
import {
    trackMetadataEditService,
    type EditableTrackMetadata as EditableTrack,
    type MetadataUpdatePayload
} from "@/features/library/service/TrackMetadataEditService";
import {COMMON_LANGUAGE_CODES, getLocalizedLanguageName} from "@/shared/metadata/languageLabels";

type ChipFieldKey = 'artists' | 'composer' | 'lyricist' | 'arranger' | 'mixer';

interface ChipFieldElements {
    container: HTMLElement;
    list: HTMLElement;
    input: HTMLInputElement;
}

interface OriginalTrackFormData {
    title: string;
    artist: string;
    album: string;
    year: string;
    genre: string;
    artists: string[];
    composer: string[];
    lyricist: string[];
    arranger: string[];
    mixer: string[];
    language: string;
    vocalTypeTag: VocalTypeOverride | '';
    vocalTypeOverride: VocalTypeOverride | '';
}

interface CoverObject {
    data?: any;
    format?: string;
    [key: string]: unknown;
}

type CoverData = string | CoverObject;

type FieldName = 'title' | 'artist' | 'album' | 'year' | 'genre';

const CHIP_FIELD_KEYS: readonly ChipFieldKey[] = ['artists', 'composer', 'lyricist', 'arranger', 'mixer'];
const CUSTOM_LANGUAGE_VALUE = '__custom__';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function getErrorStack(error: unknown): string | undefined {
    return error instanceof Error ? error.stack : undefined;
}

function normalizeStringList(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of values) {
        const trimmed = String(item || '').trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

class EditTrackInfoDialog extends Component {
    private isVisible: boolean;
    private currentTrack: EditableTrack | null;
    private selectedCoverFile: File | null;
    private originalData: OriginalTrackFormData | null;
    private coverObjectUrls: Set<string>;
    private listenersSetup: boolean;
    private chipValues: Record<ChipFieldKey, string[]>;
    private chipElements!: Record<ChipFieldKey, ChipFieldElements>;
    private dialog!: HTMLElement;
    private closeBtn!: HTMLElement;
    private cancelBtn!: HTMLElement;
    private confirmBtn!: HTMLButtonElement;
    private coverPreview!: HTMLImageElement;
    private selectCoverBtn!: HTMLElement;
    private removeCoverBtn!: HTMLElement;
    private titleInput!: HTMLInputElement;
    private artistInput!: HTMLInputElement;
    private albumInput!: HTMLInputElement;
    private yearInput!: HTMLInputElement;
    private genreInput!: HTMLInputElement;
    private languageSelect!: HTMLSelectElement;
    private languageCustomInput!: HTMLInputElement;
    private vocalTagSelect!: HTMLSelectElement;
    private vocalOverrideSelect!: HTMLSelectElement;
    private titleError!: HTMLElement;
    private artistError!: HTMLElement;
    private albumError!: HTMLElement;

    constructor() {
        super(null, false);
        this.isVisible = false;
        this.currentTrack = null;
        this.selectedCoverFile = null;
        this.originalData = null;
        this.coverObjectUrls = new Set(); // 用于跟踪创建的Object URLs
        this.listenersSetup = false; // 事件监听器是否已设置
        this.chipValues = {
            artists: [],
            composer: [],
            lyricist: [],
            arranger: [],
            mixer: []
        };
    }

    async show(track: EditableTrack | null): Promise<void> {
        if (!this.listenersSetup) {
            this.setupElements();
            this.setupEventListeners();
            this.listenersSetup = true;
        }
        if (!track) {
            console.error('❌ EditTrackInfoDialog: 无效的歌曲数据');
            return;
        }

        this.currentTrack = track;
        this.selectedCoverFile = null;
        this.isVisible = true;

        // 清理之前的Object URLs
        this.cleanupCoverUrls();

        // 填充语言下拉选项（随当前界面语言本地化）
        this.renderLanguageOptions();

        // 保存原始数据用于比较
        this.originalData = this.buildOriginalDataFromTrack(track);

        // 填充表单数据（先显示基本信息与缓存的扩展元数据）
        this.populateForm();

        // 显示对话框
        this.dialog.style.display = 'flex';

        // 聚焦到第一个输入框
        this.setTimeoutManaged(() => {
            this.titleInput.focus();
            this.titleInput.select();
        }, 100);

        // 异步从文件拉取最新元数据（确保扩展多值标签与本地覆写为最新状态）
        if (track.filePath) {
            const targetFilePath = track.filePath;
            void trackMetadataEditService.loadFreshTrackMetadata(targetFilePath).then((fresh) => {
                if (!fresh || !this.isVisible || this.currentTrack?.filePath !== targetFilePath) {
                    return;
                }
                // 如果用户已经开始修改表单，则不覆盖用户输入
                if (this.hasChanges()) {
                    return;
                }
                if (!this.currentTrack) return;
                this.currentTrack = {
                    ...this.currentTrack,
                    ...fresh,
                    cover: this.currentTrack.cover || fresh.cover
                };
                this.originalData = this.buildOriginalDataFromTrack(this.currentTrack);
                this.populateForm();
            });
        }

        // 异步加载封面（如果需要）
        if (!track.cover && track.filePath) {
            this.loadCoverFromAPI(track).then(success => {
                if (success) {
                    console.log('✅ EditTrackInfoDialog: 封面加载完成');
                }
            }).catch(error => {
                console.error('❌ EditTrackInfoDialog: 异步加载封面失败', error);
            });
        }
    }

    private buildOriginalDataFromTrack(track: EditableTrack): OriginalTrackFormData {
        const credits = track.credits || {};
        return {
            title: track.title || '',
            artist: track.artist || '',
            album: track.album || '',
            year: String(track.year || ''),
            genre: track.genre || '',
            artists: normalizeStringList(track.artists),
            composer: normalizeStringList(credits.composer),
            lyricist: normalizeStringList(credits.lyricist),
            arranger: normalizeStringList(credits.arranger),
            mixer: normalizeStringList(credits.mixer),
            language: String(track.language || '').trim().toLowerCase(),
            vocalTypeTag: track.vocalTypeTag === 'vocal' || track.vocalTypeTag === 'instrumental'
                ? track.vocalTypeTag
                : '',
            vocalTypeOverride: track.vocalTypeOverride === 'vocal' || track.vocalTypeOverride === 'instrumental'
                ? track.vocalTypeOverride
                : ''
        };
    }

    hide(): void {
        this.isVisible = false;
        this.dialog.style.display = 'none';
        this.clearForm();
        this.clearErrors();
        this.cleanupCoverUrls(); // 清理Object URLs
    }

    destroy(): void {
        this.currentTrack = null;
        this.selectedCoverFile = null;
        this.originalData = null;
        this.coverObjectUrls.clear();
        this.listenersSetup = false;
        super.destroy();
    }

    setupElements(): void {
        this.dialog = document.getElementById('edit-track-info-dialog') as HTMLElement;
        this.closeBtn = document.getElementById('edit-track-info-close') as HTMLElement;
        this.cancelBtn = document.getElementById('edit-track-info-cancel') as HTMLElement;
        this.confirmBtn = document.getElementById('edit-track-info-confirm') as HTMLButtonElement;

        // 表单元素
        this.coverPreview = document.getElementById('edit-track-cover') as HTMLImageElement;
        this.selectCoverBtn = document.getElementById('select-cover-btn') as HTMLElement;
        this.removeCoverBtn = document.getElementById('remove-cover-btn') as HTMLElement;
        this.titleInput = document.getElementById('edit-track-title') as HTMLInputElement;
        this.artistInput = document.getElementById('edit-track-artist') as HTMLInputElement;
        this.albumInput = document.getElementById('edit-track-album') as HTMLInputElement;
        this.yearInput = document.getElementById('edit-track-year') as HTMLInputElement;
        this.genreInput = document.getElementById('edit-track-genre') as HTMLInputElement;

        // 扩展元数据元素
        this.chipElements = {
            artists: {
                container: document.getElementById('edit-track-artists-editor') as HTMLElement,
                list: document.getElementById('edit-track-artists-list') as HTMLElement,
                input: document.getElementById('edit-track-artists-input') as HTMLInputElement
            },
            composer: {
                container: document.getElementById('edit-track-composer-editor') as HTMLElement,
                list: document.getElementById('edit-track-composer-list') as HTMLElement,
                input: document.getElementById('edit-track-composer-input') as HTMLInputElement
            },
            lyricist: {
                container: document.getElementById('edit-track-lyricist-editor') as HTMLElement,
                list: document.getElementById('edit-track-lyricist-list') as HTMLElement,
                input: document.getElementById('edit-track-lyricist-input') as HTMLInputElement
            },
            arranger: {
                container: document.getElementById('edit-track-arranger-editor') as HTMLElement,
                list: document.getElementById('edit-track-arranger-list') as HTMLElement,
                input: document.getElementById('edit-track-arranger-input') as HTMLInputElement
            },
            mixer: {
                container: document.getElementById('edit-track-mixer-editor') as HTMLElement,
                list: document.getElementById('edit-track-mixer-list') as HTMLElement,
                input: document.getElementById('edit-track-mixer-input') as HTMLInputElement
            }
        };

        this.languageSelect = document.getElementById('edit-track-language-select') as HTMLSelectElement;
        this.languageCustomInput = document.getElementById('edit-track-language-custom') as HTMLInputElement;
        this.vocalTagSelect = document.getElementById('edit-track-vocal-tag') as HTMLSelectElement;
        this.vocalOverrideSelect = document.getElementById('edit-track-vocal-override') as HTMLSelectElement;

        // 错误提示元素
        this.titleError = document.getElementById('edit-track-title-error') as HTMLElement;
        this.artistError = document.getElementById('edit-track-artist-error') as HTMLElement;
        this.albumError = document.getElementById('edit-track-album-error') as HTMLElement;
    }

    setupEventListeners(): void {
        // 关闭按钮
        this.addEventListenerManaged(this.closeBtn, 'click', () => this.hide());
        this.addEventListenerManaged(this.cancelBtn, 'click', () => this.hide());

        // 确认保存
        this.addEventListenerManaged(this.confirmBtn, 'click', () => this.saveChanges());

        // 封面操作
        this.addEventListenerManaged(this.selectCoverBtn, 'click', () => this.selectCover());
        this.addEventListenerManaged(this.removeCoverBtn, 'click', () => this.removeCover());

        // 输入验证
        this.addEventListenerManaged(this.titleInput, 'input', () => this.validateForm());
        this.addEventListenerManaged(this.artistInput, 'input', () => this.validateForm());
        this.addEventListenerManaged(this.albumInput, 'input', () => this.validateForm());
        this.addEventListenerManaged(this.yearInput, 'input', () => this.validateForm());
        this.addEventListenerManaged(this.genreInput, 'input', () => this.validateForm());

        // 多值标签芯片编辑器事件
        for (const field of CHIP_FIELD_KEYS) {
            this.setupChipEditorListeners(field);
        }

        // 语言与人声/纯音乐控件事件
        if (this.languageSelect) {
            this.addEventListenerManaged(this.languageSelect, 'change', () => {
                const isCustom = this.languageSelect.value === CUSTOM_LANGUAGE_VALUE;
                if (this.languageCustomInput) {
                    this.languageCustomInput.style.display = isCustom ? 'block' : 'none';
                    if (isCustom) {
                        this.languageCustomInput.focus();
                    }
                }
                this.validateForm();
            });
        }
        if (this.languageCustomInput) {
            this.addEventListenerManaged(this.languageCustomInput, 'input', () => this.validateForm());
        }
        if (this.vocalTagSelect) {
            this.addEventListenerManaged(this.vocalTagSelect, 'change', () => this.validateForm());
        }
        if (this.vocalOverrideSelect) {
            this.addEventListenerManaged(this.vocalOverrideSelect, 'change', () => this.validateForm());
        }

        // 点击遮罩关闭
        this.addEventListenerManaged(this.dialog, 'click', (e: Event) => {
            if (e.target === this.dialog) {
                this.hide();
            }
        });

        // ESC键关闭
        this.addEventListenerManaged(document, 'keydown', (e: Event) => {
            const event = e as KeyboardEvent;
            if (event.key === 'Escape' && this.isVisible) {
                this.hide();
            }
        });
    }

    private setupChipEditorListeners(field: ChipFieldKey): void {
        const els = this.chipElements[field];
        if (!els?.container || !els.input || !els.list) return;

        this.addEventListenerManaged(els.container, 'click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            const removeBtn = target?.closest('.tag-chip-remove') as HTMLElement | null;
            if (removeBtn) {
                const index = Number(removeBtn.dataset.index);
                if (!Number.isNaN(index) && index >= 0 && index < this.chipValues[field].length) {
                    this.chipValues[field].splice(index, 1);
                    this.renderChips(field);
                    this.validateForm();
                }
                return;
            }
            els.input.focus();
        });

        this.addEventListenerManaged(els.input, 'keydown', (e: Event) => {
            const event = e as KeyboardEvent;
            if (event.key === 'Enter' || event.key === ',' || event.key === ';' || event.key === '、') {
                event.preventDefault();
                this.commitChipInput(field);
            } else if (event.key === 'Backspace' && !els.input.value && this.chipValues[field].length > 0) {
                this.chipValues[field].pop();
                this.renderChips(field);
                this.validateForm();
            }
        });

        this.addEventListenerManaged(els.input, 'blur', () => {
            if (els.input.value.trim()) {
                this.commitChipInput(field);
            }
        });
    }

    private commitChipInput(field: ChipFieldKey): void {
        const els = this.chipElements[field];
        if (!els?.input) return;
        const raw = els.input.value.trim();
        if (!raw) return;

        const parts = raw
            .split(/[,;、，；]+/)
            .map(item => item.trim())
            .filter(Boolean);

        let changed = false;
        for (const part of parts) {
            if (!this.chipValues[field].includes(part)) {
                this.chipValues[field].push(part);
                changed = true;
            }
        }
        els.input.value = '';
        if (changed) {
            this.renderChips(field);
            this.validateForm();
        }
    }

    private renderChips(field: ChipFieldKey): void {
        const els = this.chipElements[field];
        if (!els?.list) return;

        els.list.innerHTML = '';
        this.chipValues[field].forEach((value, index) => {
            const chip = document.createElement('span');
            chip.className = 'tag-chip';

            const label = document.createElement('span');
            label.className = 'tag-chip-text';
            label.textContent = value;

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'tag-chip-remove';
            removeBtn.dataset.index = String(index);
            removeBtn.setAttribute('aria-label', value);
            removeBtn.textContent = '×';

            chip.appendChild(label);
            chip.appendChild(removeBtn);
            els.list.appendChild(chip);
        });
    }

    private renderLanguageOptions(): void {
        if (!this.languageSelect) return;
        const currentValue = this.languageSelect.value;
        this.languageSelect.innerHTML = '';

        const unsetOpt = document.createElement('option');
        unsetOpt.value = '';
        unsetOpt.textContent = t('app:vocalTagUnset');
        this.languageSelect.appendChild(unsetOpt);

        for (const code of COMMON_LANGUAGE_CODES) {
            const opt = document.createElement('option');
            opt.value = code;
            opt.textContent = getLocalizedLanguageName(code);
            this.languageSelect.appendChild(opt);
        }

        const customOpt = document.createElement('option');
        customOpt.value = CUSTOM_LANGUAGE_VALUE;
        customOpt.textContent = t('app:languageOtherCustom');
        this.languageSelect.appendChild(customOpt);

        if (currentValue) {
            this.languageSelect.value = currentValue;
        }
    }

    private getSelectedLanguage(): string {
        if (!this.languageSelect) return '';
        if (this.languageSelect.value === CUSTOM_LANGUAGE_VALUE) {
            return (this.languageCustomInput?.value || '').trim().toLowerCase();
        }
        return this.languageSelect.value.trim().toLowerCase();
    }

    private setSelectedLanguage(code: string): void {
        if (!this.languageSelect) return;
        const normalized = String(code || '').trim().toLowerCase();
        if (!normalized) {
            this.languageSelect.value = '';
            if (this.languageCustomInput) {
                this.languageCustomInput.value = '';
                this.languageCustomInput.style.display = 'none';
            }
            return;
        }
        if (COMMON_LANGUAGE_CODES.includes(normalized)) {
            this.languageSelect.value = normalized;
            if (this.languageCustomInput) {
                this.languageCustomInput.value = '';
                this.languageCustomInput.style.display = 'none';
            }
        } else {
            this.languageSelect.value = CUSTOM_LANGUAGE_VALUE;
            if (this.languageCustomInput) {
                this.languageCustomInput.value = normalized;
                this.languageCustomInput.style.display = 'block';
            }
        }
    }

    // 清理创建的Object URLs
    cleanupCoverUrls() {
        if (this.coverObjectUrls && this.coverObjectUrls.size > 0) {
            console.log(`🧹 EditTrackInfoDialog: 清理 ${this.coverObjectUrls.size} 个Object URLs`);
            this.coverObjectUrls.forEach(url => {
                this.revokeObjectUrlManaged(url);
            });
            this.coverObjectUrls.clear();
        }
    }

    // 使用API加载封面
    async loadCoverFromAPI(track: EditableTrack): Promise<boolean> {
        try {
            const imageUrl = await trackMetadataEditService.loadCover(track);
            if (imageUrl) {
                track.cover = imageUrl;

                if (this.isVisible) {
                    this.refreshCoverPreview();
                }

                return true;
            }

            return false;
        } catch (error) {
            console.error('获取封面失败:', error);
            return false;
        }
    }

    populateForm(): void {
        if (!this.currentTrack) return;

        // 填充基本信息
        this.titleInput.value = this.currentTrack.title || '';
        this.artistInput.value = this.currentTrack.artist || '';
        this.albumInput.value = this.currentTrack.album || '';
        this.yearInput.value = String(this.currentTrack.year || '');
        this.genreInput.value = this.currentTrack.genre || '';

        // 填充多值芯片字段
        const credits = this.currentTrack.credits || {};
        this.chipValues.artists = normalizeStringList(this.currentTrack.artists);
        this.chipValues.composer = normalizeStringList(credits.composer);
        this.chipValues.lyricist = normalizeStringList(credits.lyricist);
        this.chipValues.arranger = normalizeStringList(credits.arranger);
        this.chipValues.mixer = normalizeStringList(credits.mixer);
        for (const field of CHIP_FIELD_KEYS) {
            if (this.chipElements[field]?.input) {
                this.chipElements[field].input.value = '';
            }
            this.renderChips(field);
        }

        // 填充语言与人声/纯音乐分类
        this.setSelectedLanguage(this.currentTrack.language || '');
        if (this.vocalTagSelect) {
            this.vocalTagSelect.value =
                this.currentTrack.vocalTypeTag === 'vocal' || this.currentTrack.vocalTypeTag === 'instrumental'
                    ? this.currentTrack.vocalTypeTag
                    : '';
        }
        if (this.vocalOverrideSelect) {
            this.vocalOverrideSelect.value =
                this.currentTrack.vocalTypeOverride === 'vocal' || this.currentTrack.vocalTypeOverride === 'instrumental'
                    ? this.currentTrack.vocalTypeOverride
                    : '';
        }

        // 设置封面（支持异步加载的封面数据）
        this.updateCoverPreview();

        // 验证表单
        this.validateForm();
    }

    // 刷新封面预览（用于异步加载封面后的更新）
    refreshCoverPreview(): void {
        console.log('🔄 EditTrackInfoDialog: 刷新封面预览');
        this.updateCoverPreview();
    }

    updateCoverPreview(): void {
        try {
            if (this.selectedCoverFile) {
                const reader = new FileReader();
                reader.onload = (e: ProgressEvent<FileReader>) => {
                    const dataUrl = e.target?.result;
                    if (typeof dataUrl !== 'string') {
                        this.setDefaultCover();
                        this.showError(t('messages:couldNotLoadArtworkPreview'));
                        return;
                    }
                    this.coverPreview.src = dataUrl;
                };
                reader.onerror = () => {
                    this.coverPreview.src = 'assets/images/default-cover.svg';
                    this.showError(t('messages:couldNotLoadArtworkPreview'));
                };
                reader.readAsDataURL(this.selectedCoverFile);
            } else if (this.currentTrack?.cover) {
                this.processCoverData(this.currentTrack.cover);
            } else {
                this.coverPreview.src = 'assets/images/default-cover.svg';
            }
        } catch (error) {
            console.error('❌ EditTrackInfoDialog: 更新封面预览失败', error);
            this.coverPreview.src = 'assets/images/default-cover.svg';
        }
    }

    // 处理不同格式的封面数据
    processCoverData(coverData: CoverData | null | undefined): void {
        try {
            if (coverData === null || coverData === undefined) {
                this.setDefaultCover();
                return;
            }

            if (typeof coverData === 'string') {
                if (coverData.trim() === '') {
                    this.setDefaultCover();
                    return;
                }

                if (this.isValidUrl(coverData)) {
                    this.setCoverWithValidation(coverData);
                } else {
                    const base64Url = `data:image/jpeg;base64,${coverData}`;
                    this.setCoverWithValidation(base64Url);
                }
            } else if (typeof coverData === 'object') {
                if (coverData.data) {
                    this.convertCoverObjectToUrl(coverData);
                } else {
                    this.setDefaultCover();
                }
            } else {
                this.setDefaultCover();
            }
        } catch (error) {
            console.error('❌ EditTrackInfoDialog: 处理封面数据失败', error);
            this.setDefaultCover();
        }
    }

    // 验证URL是否有效
    isValidUrl(url: unknown): url is string {
        if (!url || typeof url !== 'string') {
            return false;
        }
        const validPrefixes = ['data:', 'blob:', 'file:', 'http:', 'https:'];
        return validPrefixes.some(prefix => url.startsWith(prefix));
    }

    // 设置封面并添加验证
    setCoverWithValidation(url: unknown): void {
        if (typeof url !== 'string' || !url.trim()) {
            this.setDefaultCover();
            return;
        }

        this.coverPreview.onload = null;
        this.coverPreview.onerror = () => {
            this.setDefaultCover();
        };
        this.coverPreview.src = url;
    }

    // 设置默认封面
    setDefaultCover(): void {
        this.coverPreview.src = 'assets/images/default-cover.svg';
        this.coverPreview.onload = null;
        this.coverPreview.onerror = null;
    }

    // 检查是否为类似Buffer的对象
    isBufferLike(obj: any): boolean {
        if (!obj) return false;
        if (typeof obj === 'object' &&
            typeof obj.length === 'number' &&
            typeof obj.constructor === 'function') {
            if (obj.constructor.name === 'Buffer') {
                return true;
            }
            if (typeof obj.slice === 'function' &&
                typeof obj.toString === 'function' &&
                obj.length >= 0) {
                return true;
            }
        }
        return false;
    }

    // 将封面对象转换为可用的URL
    convertCoverObjectToUrl(coverObject: CoverObject): void {
        try {
            let imageData = coverObject.data;
            const format = coverObject.format || 'jpeg';

            if (!imageData) {
                this.setDefaultCover();
                return;
            }

            if (imageData instanceof ArrayBuffer) {
                imageData = new Uint8Array(imageData);
            } else if (Array.isArray(imageData)) {
                imageData = new Uint8Array(imageData);
            } else if (imageData instanceof Uint8Array) {
                // 已是正确格式
            } else if (this.isBufferLike(imageData)) {
                imageData = new Uint8Array(imageData);
            } else {
                try {
                    if (imageData.length && typeof imageData.length === 'number') {
                        imageData = new Uint8Array(imageData);
                    } else {
                        throw new Error(t('audit:unsupportedCoverData'));
                    }
                } catch {
                    this.setDefaultCover();
                    return;
                }
            }

            if (!imageData.length || imageData.length === 0) {
                this.setDefaultCover();
                return;
            }

            const mimeType = format.toLowerCase();
            const blob = new Blob([imageData], {type: mimeType});
            if (blob.size === 0) {
                this.setDefaultCover();
                return;
            }

            const objectUrl = this.manageObjectUrl(URL.createObjectURL(blob));
            if (!objectUrl) {
                this.setDefaultCover();
                return;
            }

            this.coverPreview.src = objectUrl;
            this.coverPreview.onload = null;
            this.coverPreview.onerror = () => {
                this.revokeObjectUrlManaged(objectUrl);
                this.coverObjectUrls.delete(objectUrl);
                this.setDefaultCover();
            };

            this.coverObjectUrls.add(objectUrl);
        } catch (error) {
            console.error('❌ EditTrackInfoDialog: 转换封面对象失败', {
                message: getErrorMessage(error),
                stack: getErrorStack(error)
            });
            this.setDefaultCover();
        }
    }

    async selectCover(): Promise<void> {
        try {
            const result = await trackMetadataEditService.selectCoverFile();
            if (result.error) {
                this.showError(result.error);
                return;
            }
            if (!result.canceled && result.file) {
                this.selectedCoverFile = result.file;
                this.updateCoverPreview();
                this.validateForm();
            }
        } catch (error) {
            console.error('❌ EditTrackInfoDialog: 选择封面失败', error);
            this.showError(t('dynamic:artworkSelectionFailed', {details: getErrorMessage(error) || t('messages:unknownError')}));
        }
    }

    removeCover(): void {
        this.selectedCoverFile = null;
        this.coverPreview.src = 'assets/images/default-cover.svg';
        this.validateForm();
    }

    validateForm(): boolean {
        this.clearErrors();
        let isValid = true;

        // 验证歌曲名称
        const title = this.titleInput.value.trim();
        if (!title) {
            this.showFieldError('title', t('messages:trackNameIsRequired'));
            isValid = false;
        } else if (title.length > 100) {
            this.showFieldError('title', t('messages:trackNamesMustBeAtMost100Characters'));
            isValid = false;
        }

        // 验证艺术家
        const artist = this.artistInput.value.trim();
        if (!artist) {
            this.showFieldError('artist', t('messages:artistIsRequired'));
            isValid = false;
        } else if (artist.length > 100) {
            this.showFieldError('artist', t('messages:artistNamesMustBeAtMost100Characters'));
            isValid = false;
        }

        // 验证专辑（可选）
        const album = this.albumInput.value.trim();
        if (album.length > 100) {
            this.showFieldError('album', t('messages:albumNamesMustBeAtMost100Characters'));
            isValid = false;
        }

        // 验证年份（可选）
        const year = this.yearInput.value.trim();
        const yearNumber = Number(year);
        if (year && (Number.isNaN(yearNumber) || yearNumber < 1900 || yearNumber > 2099)) {
            this.showFieldError('year', t('messages:enterAValidYear19002099'));
            isValid = false;
        }

        // 检查是否有更改
        const hasChanges = this.hasChanges();

        // 更新确认按钮状态
        this.confirmBtn.disabled = !isValid || !hasChanges;

        return isValid;
    }

    hasChanges(): boolean {
        if (!this.originalData) {
            return this.selectedCoverFile !== null;
        }

        const basicFields: Record<FieldName, string> = {
            title: this.titleInput.value.trim(),
            artist: this.artistInput.value.trim(),
            album: this.albumInput.value.trim(),
            year: this.yearInput.value.trim(),
            genre: this.genreInput.value.trim()
        };

        for (const key of Object.keys(basicFields) as FieldName[]) {
            if (basicFields[key] !== (this.originalData[key] || '')) {
                return true;
            }
        }

        // 检查多值芯片字段是否有变化
        for (const field of CHIP_FIELD_KEYS) {
            if (!areStringArraysEqual(this.chipValues[field], this.originalData[field])) {
                return true;
            }
            if (this.chipElements[field]?.input?.value.trim()) {
                return true;
            }
        }

        // 检查语言与人声/纯音乐分类是否有变化
        if (this.getSelectedLanguage() !== this.originalData.language) {
            return true;
        }
        const currentVocalTag = (this.vocalTagSelect?.value || '') as VocalTypeOverride | '';
        if (currentVocalTag !== this.originalData.vocalTypeTag) {
            return true;
        }
        const currentVocalOverride = (this.vocalOverrideSelect?.value || '') as VocalTypeOverride | '';
        if (currentVocalOverride !== this.originalData.vocalTypeOverride) {
            return true;
        }

        // 检查是否选择了新封面
        return this.selectedCoverFile !== null;
    }

    showFieldError(field: FieldName, message: string): void {
        const errorElements: Partial<Record<FieldName, HTMLElement>> = {
            title: this.titleError,
            artist: this.artistError,
            album: this.albumError
        };
        const errorElement = errorElements[field];
        if (errorElement) {
            errorElement.textContent = message;
            errorElement.style.display = 'block';
        }
    }

    clearErrors(): void {
        this.titleError.style.display = 'none';
        this.artistError.style.display = 'none';
        this.albumError.style.display = 'none';
    }

    showError(message: string): void {
        console.error('❌ EditTrackInfoDialog:', message);
        trackMetadataEditService.showError(message);
    }

    clearForm(): void {
        this.titleInput.value = '';
        this.artistInput.value = '';
        this.albumInput.value = '';
        this.yearInput.value = '';
        this.genreInput.value = '';
        for (const field of CHIP_FIELD_KEYS) {
            this.chipValues[field] = [];
            if (this.chipElements?.[field]?.input) {
                this.chipElements[field].input.value = '';
            }
            if (this.chipElements?.[field]?.list) {
                this.chipElements[field].list.innerHTML = '';
            }
        }
        if (this.languageSelect) this.languageSelect.value = '';
        if (this.languageCustomInput) {
            this.languageCustomInput.value = '';
            this.languageCustomInput.style.display = 'none';
        }
        if (this.vocalTagSelect) this.vocalTagSelect.value = '';
        if (this.vocalOverrideSelect) this.vocalOverrideSelect.value = '';
        this.coverPreview.src = 'assets/images/default-cover.svg';
        this.selectedCoverFile = null;
        this.confirmBtn.disabled = true;
    }

    async saveChanges(): Promise<void> {
        // 先提交所有多值芯片框中尚未按 Enter 的输入内容
        for (const field of CHIP_FIELD_KEYS) {
            this.commitChipInput(field);
        }

        if (!this.validateForm()) {
            return;
        }
        if (!this.currentTrack) {
            return;
        }

        try {
            this.confirmBtn.disabled = true;
            setLocalizedText(this.confirmBtn, 'messages:saving', {}, 'textContent');

            const track = this.currentTrack;
            const language = this.getSelectedLanguage();
            const vocalTypeTagValue = (this.vocalTagSelect?.value || '') as VocalTypeOverride | '';
            const vocalTypeOverrideValue = (this.vocalOverrideSelect?.value || '') as VocalTypeOverride | '';

            const updatedData: MetadataUpdatePayload = {
                filePath: track.filePath,
                title: this.titleInput.value.trim(),
                artist: this.artistInput.value.trim(),
                album: this.albumInput.value.trim(),
                year: this.yearInput.value.trim() || null,
                genre: this.genreInput.value.trim() || null,
                artists: [...this.chipValues.artists],
                composer: [...this.chipValues.composer],
                lyricist: [...this.chipValues.lyricist],
                arranger: [...this.chipValues.arranger],
                mixer: [...this.chipValues.mixer],
                language: language || null,
                vocalTypeTag: vocalTypeTagValue || null,
                vocalTypeOverride: vocalTypeOverrideValue || null
            };

            const result = await trackMetadataEditService.saveTrackMetadata(track, updatedData, this.selectedCoverFile);
            if (this.selectedCoverFile) {
                this.selectedCoverFile = null;
                this.updateCoverPreview();
            }

            this.emit('trackUpdated', result);
            this.hide();
        } catch (error) {
            console.error('❌ EditTrackInfoDialog: 保存失败', error);

            const code = (error as {code?: string})?.code;
            const summaries: Record<string, string> = {
                METADATA_PERMISSION_DENIED: 'messages:cannotWriteToTheFileCheckWhetherAnotherApplicationIs',
                METADATA_UNSUPPORTED_FORMAT: 'messages:thisFileFormatDoesNotSupportMetadataEditing',
                METADATA_NETWORK_FAILED: 'messages:cannotAccessTheNetworkFileCheckYourConnection'
            };
            const summary = t(summaries[code || ''] || 'messages:couldNotUpdateTrackInformation');
            const details = getErrorMessage(error);
            const errorMessage = details ? summary + '\n' + details : summary;
            this.showError(errorMessage);
        } finally {
            this.confirmBtn.disabled = false;
            setLocalizedText(this.confirmBtn, 'app:saveChanges', {}, 'textContent');
        }
    }
}

export { EditTrackInfoDialog };
