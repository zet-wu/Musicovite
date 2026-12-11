import {nativeT} from '../services/i18n/Translation';
// 原生音频引擎控制器

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {BaseController, Controller, IpcHandle} from '../decorators/IpcHandler';
import {WindowManager} from '../core/WindowManager';
import {NetworkFileAdapter} from '../services/network/NetworkFileAdapter';
import {assertReadableAudioFilePath} from '../utils/audioFileSecurity';

@Controller('native-audio')
export class NativeAudioController extends BaseController {
    private engine: any = null;
    private pollInterval: NodeJS.Timeout | null = null;
    private currentTempFilePath: string | null = null;

    constructor(
        private nativeAudioModule: any,
        private windowManager: WindowManager,
        private networkFileAdapter: NetworkFileAdapter
    ) {
        super();
    }

    private notInitializedResult(extra?: Record<string, unknown>): any {
        return {success: false, error: nativeT('errors:audioEngineIsNotInitialized'), ...extra};
    }

    private runWithEngine<T>(fn: (engine: any) => T, extra?: Record<string, unknown>): any {
        if (!this.engine) return this.notInitializedResult(extra);
        try {
            return fn(this.engine);
        } catch (e: any) {
            return {success: false, error: e.message, ...extra};
        }
    }

    private async runWithEngineAsync<T>(fn: (engine: any) => Promise<T>, extra?: Record<string, unknown>): Promise<any> {
        if (!this.engine) return this.notInitializedResult(extra);
        try {
            return await fn(this.engine);
        } catch (e: any) {
            return {success: false, error: e.message, ...extra};
        }
    }

    private stopPolling(): void {
        if (this.pollInterval) {
            clearInterval(this.pollInterval);
            this.pollInterval = null;
        }
    }

    private startPolling(): void {
        this.stopPolling();
        this.pollInterval = setInterval(() => {
            if (!this.engine) return;
            try {
                const event = this.engine.pollEvents();
                if (event) this.dispatchEvent(event);
            } catch {
                // 引擎销毁或切换期间轮询可能抛错，交由下一周期或重初始化恢复
            }
        }, 500);
    }

    private dispatchEvent(event: string): void {
        const win = this.windowManager.getMainWindow();
        if (!win || win.isDestroyed()) return;
        if (event === 'finished') win.webContents.send('native-audio:track-ended');
        else if (event.startsWith('error:')) win.webContents.send('native-audio:error', event.substring(6));
    }

    private async cleanupTempFile(): Promise<void> {
        if (this.currentTempFilePath) {
            const p = this.currentTempFilePath;
            this.currentTempFilePath = null;
            try {
                await fs.promises.unlink(p);
            } catch (e: any) {
                if (e.code !== 'ENOENT') console.warn(`⚠️ 清理临时文件失败: ${e.message}`);
            }
        }
    }

    @IpcHandle('native-audio:initialize')
    async initialize(shareMode?: string): Promise<any> {
        try {
            if (!this.nativeAudioModule?.NativeAudioEngine) return {success: false, error: nativeT('errors:nativeAudioEngineIsUnavailable')};
            if (this.engine) {
                console.log('ℹ️ Native音频引擎已初始化，复用现有实例');
                if (shareMode === 'exclusive' || shareMode === 'shared') {
                    const currentModeResult = this.engine.getShareMode?.();
                    const currentMode = typeof currentModeResult === 'string' ? currentModeResult : currentModeResult?.mode;
                    if (currentMode && currentMode !== shareMode) {
                        const switchResult = await this.engine.switchShareMode(shareMode);
                        if (!switchResult?.success) return switchResult;
                    }
                }
                this.startPolling();
                return {success: true};
            }

            this.engine = new this.nativeAudioModule.NativeAudioEngine();
            const result = await this.engine.initialize(shareMode);
            if (!result?.success) {
                this.engine = null;
                this.stopPolling();
                return result;
            }

            this.startPolling();
            console.log('✅ Native音频引擎初始化成功');
            return result;
        } catch (error: any) {
            console.error('❌ Native音频引擎初始化失败:', error);
            return {success: false, error: error.message};
        }
    }

    @IpcHandle('native-audio:load-track')
    async loadTrack(filePath: string): Promise<any> {
        return this.runWithEngineAsync(async engine => {
            const oldTemp = this.currentTempFilePath;
            let actualPath = filePath;
            let downloadedTempPath: string | null = null;
            const isNetworkPath = this.networkFileAdapter.isNetworkPath(filePath);
            assertReadableAudioFilePath(filePath, isNetworkPath);

            if (isNetworkPath) {
                const ext = path.extname(filePath);
                const tempPath = path.join(os.tmpdir(), `musicbox_native_audio_${Date.now()}${ext}`);
                try {
                    const buffer = await this.networkFileAdapter.readFile(filePath);
                    await fs.promises.writeFile(tempPath, buffer);
                    actualPath = tempPath;
                    downloadedTempPath = tempPath;
                } catch (e: any) {
                    return {success: false, error: `下载网络文件失败: ${e.message}`};
                }
            }

            if (this.engine !== engine) {
                if (downloadedTempPath) {
                    fs.promises.unlink(downloadedTempPath).catch(() => undefined);
                }
                return this.notInitializedResult();
            }

            this.currentTempFilePath = downloadedTempPath;
            const result = await engine.loadTrack(actualPath);
            if (result.success !== 0 && oldTemp && oldTemp !== this.currentTempFilePath) {
                fs.promises.unlink(oldTemp).catch(() => undefined);
            }
            return result;
        });
    }

    @IpcHandle('native-audio:play')
    async play(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.play());
    }

    @IpcHandle('native-audio:pause')
    async pause(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.pause());
    }

    @IpcHandle('native-audio:stop')
    async stop(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.stop());
    }

    @IpcHandle('native-audio:seek')
    seek(position: number): any {
        return this.runWithEngine(engine => engine.seek(position));
    }

    @IpcHandle('native-audio:set-volume')
    async setVolume(volume: number): Promise<any> {
        return this.runWithEngineAsync(engine => engine.setVolume(volume));
    }

    @IpcHandle('native-audio:get-position')
    async getPosition(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.getPosition(), {position: 0});
    }

    @IpcHandle('native-audio:set-visualization-enabled')
    setVisualizationEnabled(enabled: boolean): void {
        if (typeof enabled !== 'boolean') throw new Error(nativeT('errors:invalidVisualizationFlag'));
        this.engine?.setVisualizationEnabled(enabled);
    }

    @IpcHandle('native-audio:get-visualization-frame')
    getVisualizationFrame(): unknown {
        return this.engine?.getVisualizationFrame() ?? null;
    }

    @IpcHandle('native-audio:get-render-stats')
    async getRenderStats(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.getRenderStats());
    }

    @IpcHandle('native-audio:reset-render-stats')
    async resetRenderStats(): Promise<any> {
        return this.runWithEngineAsync(engine => engine.resetRenderStats());
    }

    @IpcHandle('native-audio:set-equalizer-enabled')
    async setEqEnabled(enabled: boolean): Promise<any> {
        return this.runWithEngineAsync(async engine => {
            await engine.setEqualizerEnabled(enabled);
            return {success: true};
        });
    }

    @IpcHandle('native-audio:is-equalizer-enabled')
    isEqEnabled(): any {
        return this.runWithEngine(engine => ({success: true, enabled: engine.isEqualizerEnabled()}));
    }

    @IpcHandle('native-audio:set-equalizer-preamp')
    async setEqPreamp(gain: number): Promise<any> {
        return this.runWithEngineAsync(async engine => await engine.setEqualizerPreamp(gain) && {success: true});
    }

    @IpcHandle('native-audio:get-equalizer-preamp')
    getEqPreamp(): any {
        return this.runWithEngine(engine => ({success: true, preamp: engine.getEqualizerPreamp()}));
    }

    @IpcHandle('native-audio:set-equalizer-band-gain')
    async setEqBandGain(band: number, gain: number): Promise<any> {
        return this.runWithEngineAsync(async engine => await engine.setEqualizerBandGain(band, gain) && {success: true});
    }

    @IpcHandle('native-audio:get-equalizer-band-gain')
    getEqBandGain(band: number): any {
        return this.runWithEngine(engine => ({success: true, gain: engine.getEqualizerBandGain(band)}));
    }

    @IpcHandle('native-audio:set-equalizer-band-q')
    async setEqBandQ(band: number, q: number): Promise<any> {
        return this.runWithEngineAsync(async engine => await engine.setEqualizerBandQ(band, q) && {success: true});
    }

    @IpcHandle('native-audio:get-equalizer-band-q')
    getEqBandQ(band: number): any {
        return this.runWithEngine(engine => ({success: true, q: engine.getEqualizerBandQ(band)}));
    }

    @IpcHandle('native-audio:reset-equalizer')
    async resetEq(): Promise<any> {
        return this.runWithEngineAsync(async engine => await engine.resetEqualizer() && {success: true});
    }

    @IpcHandle('native-audio:apply-equalizer-preset')
    async applyEqPreset(preset: any): Promise<any> {
        return this.runWithEngineAsync(async engine => await engine.applyEqualizerPreset(preset) && {success: true});
    }

    @IpcHandle('native-audio:get-equalizer-frequency-response')
    getEqFreqResponse(): any {
        return this.runWithEngine(engine => ({success: true, response: engine.getEqualizerFrequencyResponse()}));
    }

    @IpcHandle('native-audio:set-equalizer-mode')
    setEqMode(mode: string): any {
        return this.runWithEngine(engine => ({success: engine.setEqualizerMode(mode)}));
    }

    @IpcHandle('native-audio:get-equalizer-mode')
    getEqMode(): any {
        return this.runWithEngine(engine => ({success: true, mode: engine.getEqualizerMode()}));
    }

    @IpcHandle('native-audio:parametric-is-enabled')
    parametricIsEnabled(): any {
        return this.runWithEngine(engine => ({success: true, enabled: engine.parametricIsEnabled()}));
    }

    @IpcHandle('native-audio:parametric-set-enabled')
    parametricSetEnabled(enabled: boolean): any {
        return this.runWithEngine(engine => {
            engine.setEqualizerMode(enabled ? 'parametric' : 'graphic');
            engine.parametricSetEnabled(enabled);
            return {success: true};
        });
    }

    @IpcHandle('native-audio:parametric-set-preamp')
    async parametricSetPreamp(gain: number): Promise<any> {
        return this.runWithEngine(engine => {
            engine.parametricSetPreamp(gain);
            return {success: true};
        });
    }

    @IpcHandle('native-audio:parametric-get-preamp')
    parametricGetPreamp(): any {
        return this.runWithEngine(engine => ({success: true, preamp: engine.parametricGetPreamp()}));
    }

    @IpcHandle('native-audio:parametric-add-band')
    parametricAddBand({frequency, gain, q, filterType}: any): any {
        return this.runWithEngine(engine => {
            const bandId = engine.parametricAddBand(frequency, gain, q, filterType);
            return bandId === -1 ? {success: false, error: nativeT('errors:couldNotAddBand')} : {success: true, bandId};
        });
    }

    @IpcHandle('native-audio:parametric-remove-band')
    parametricRemoveBand(bandId: number): any {
        return this.runWithEngine(engine => ({success: engine.parametricRemoveBand(bandId)}));
    }

    @IpcHandle('native-audio:parametric-update-band')
    parametricUpdateBand({bandId, frequency, gain, q, filterType, enabled}: any): any {
        return this.runWithEngine(engine => ({
            success: engine.parametricUpdateBand(
                bandId,
                frequency ?? null, gain ?? null, q ?? null, filterType ?? null, enabled ?? null
            )
        }));
    }

    @IpcHandle('native-audio:parametric-get-bands')
    parametricGetBands(): any {
        return this.runWithEngine(engine => ({success: true, bands: engine.parametricGetBands()}));
    }

    @IpcHandle('native-audio:parametric-get-band')
    parametricGetBand(bandId: number): any {
        return this.runWithEngine(engine => ({success: true, band: engine.parametricGetBand(bandId)}));
    }

    @IpcHandle('native-audio:parametric-reset')
    parametricReset(): object {
        return this.runWithEngine(engine => {
            engine.parametricReset();
            return {success: true};
        });
    }

    @IpcHandle('native-audio:parametric-clear-bands')
    parametricClearBands(): any {
        return this.runWithEngine(engine => {
            engine.parametricClearBands();
            return {success: true};
        });
    }

    @IpcHandle('native-audio:set-share-mode')
    setShareMode(mode: string): any {
        return this.runWithEngine(engine => ({success: engine.setShareMode(mode)}));
    }

    @IpcHandle('native-audio:get-share-mode')
    getShareMode(): any {
        return this.runWithEngine(engine => ({success: true, mode: engine.getShareMode()}));
    }

    @IpcHandle('native-audio:switch-share-mode')
    async switchShareMode(mode: string): Promise<any> {
        return this.runWithEngineAsync(engine => engine.switchShareMode(mode));
    }

    @IpcHandle('native-audio:destroy')
    async destroyEngine(): Promise<any> {
        try {
            this.stopPolling();
            if (this.engine) {
                await this.engine.destroy();
                this.engine = null;
            }
            await this.cleanupTempFile();
            return {success: true};
        } catch (e: any) {
            return {success: false, error: e.message};
        }
    }
}
