import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('electron', () => ({
    app: {
        getPath: () => '.'
    }
}));

import {CURRENT_METADATA_VERSION, LibraryCacheManager} from '../../../main/services/library/LibraryCacheManager';
import {assertReadableAudioFilePath} from '../../../main/utils/audioFileSecurity';
import {MetadataHandler} from '../../../main/services/library/MetadataHandler';

const tempDirs = [];

function createTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicovite-ext-cache-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});

describe('LibraryCacheManager v2 扩展元数据与覆写持久化', () => {
    it('无损加载 v1 缓存并标记旧条目为 outdatedMetadata 以触发后台静默补扫', async () => {
        const dir = createTempDir();
        const audioFile = path.join(dir, 'song.m4a');
        fs.writeFileSync(audioFile, 'dummy-audio');
        const stats = fs.statSync(audioFile);

        const helper = new LibraryCacheManager();
        const cacheFile = path.join(dir, 'music-library-cache.json');
        const v1Cache = {
            version: 1,
            lastUpdated: Date.now(),
            scannedDirectories: [dir],
            ignoredFiles: [],
            tracks: [{
                fileId: helper.generateFileId(audioFile, stats),
                filePath: audioFile,
                fileName: 'song.m4a',
                title: 'Old Track',
                artist: 'Old Artist',
                album: 'Old Album',
                duration: 180,
                fileSize: stats.size,
                lastModified: stats.mtime.getTime()
            }],
            playlists: [],
            librarySources: [],
            statistics: {totalTracks: 1, totalDuration: 180, totalSize: stats.size}
        };
        fs.writeFileSync(cacheFile, JSON.stringify(v1Cache), 'utf8');

        const manager = new LibraryCacheManager();
        manager.cacheFilePath = path.join(dir, 'music-library-cache.json');
        await manager.loadCache();
        expect(manager.cache.version).toBe(2);
        expect(manager.getAllTracks()).toHaveLength(1);

        const validation = await manager.validateCachedTracks();
        expect(validation.valid).toHaveLength(1);
        expect(validation.outdatedMetadata).toHaveLength(1);
        expect(validation.outdatedMetadata[0].filePath).toBe(audioFile);
    });

    it('手动 vocalTypeOverrides 在保存重载与清空曲库索引后仍完整保留', async () => {
        const dir = createTempDir();
        const audioFile = path.join(dir, 'track.flac');
        fs.writeFileSync(audioFile, 'dummy-flac');
        const stats = fs.statSync(audioFile);

        const manager = new LibraryCacheManager();
        manager.cacheFilePath = path.join(dir, 'music-library-cache.json');
        await manager.loadCache();
        manager.addTrack({
            filePath: audioFile,
            fileName: 'track.flac',
            title: 'Test Song',
            artist: 'Tester',
            album: 'Album',
            duration: 200,
            language: 'zxx',
            vocalTypeTag: null,
            vocalType: 'instrumental',
            vocalTypeSource: 'language',
            metadataVersion: 2
        }, audioFile, stats);

        // 手动覆写为 vocal（高于 LANGUAGE=zxx）
        const updated = manager.setVocalTypeOverride(audioFile, 'vocal');
        expect(updated?.vocalType).toBe('vocal');
        expect(updated?.vocalTypeSource).toBe('manual');
        expect(updated?.vocalTypeOverride).toBe('vocal');

        await manager.saveCache();

        // 重载后应保持 manual vocal
        const reloaded = new LibraryCacheManager();
        reloaded.cacheFilePath = path.join(dir, 'music-library-cache.json');
        await reloaded.loadCache();
        const reloadedTrack = reloaded.getAllTracks()[0];
        expect(reloadedTrack.vocalType).toBe('vocal');
        expect(reloadedTrack.vocalTypeSource).toBe('manual');
        expect(reloadedTrack.vocalTypeOverride).toBe('vocal');

        // 清空曲库索引后重新扫描同一路径，手动覆写仍生效
        await reloaded.clearLibraryIndex();
        reloaded.addTrack({
            filePath: audioFile,
            fileName: 'track.flac',
            title: 'Test Song',
            artist: 'Tester',
            album: 'Album',
            duration: 200,
            language: 'zxx',
            vocalTypeTag: null,
            metadataVersion: 2
        }, audioFile, stats);
        const readded = reloaded.getAllTracks()[0];
        expect(readded.vocalType).toBe('vocal');
        expect(readded.vocalTypeSource).toBe('manual');
        expect(readded.vocalTypeOverride).toBe('vocal');
    });

    it('修改文件元数据后迁移 fileId 时同步保留歌单成员关系并支持按创作者字段搜索', async () => {
        const dir = createTempDir();
        const audioFile = path.join(dir, 'symphogear.m4a');
        fs.writeFileSync(audioFile, 'initial-bytes');
        const stats1 = fs.statSync(audioFile);

        const manager = new LibraryCacheManager();
        manager.cacheFilePath = path.join(dir, 'music-library-cache.json');
        const added = manager.addTrack({
            filePath: audioFile,
            fileName: 'symphogear.m4a',
            title: 'RADIANT FORCE',
            artist: '立花響×風鳴翼',
            artists: ['立花響', '風鳴翼'],
            credits: {
                composer: ['上松範康'],
                lyricist: ['上松範康'],
                arranger: ['藤間仁'],
                mixer: ['近藤久芳']
            },
            album: 'GX',
            duration: 240,
            language: 'jpn',
            vocalTypeTag: 'vocal',
            metadataVersion: 2
        }, audioFile, stats1);

        const oldFileId = added.fileId;
        const playlist = manager.createPlaylist('最爱燃曲');
        manager.addTrackToPlaylist(playlist.id, oldFileId);

        // 模拟文件修改导致 size/mtime 变化，重新计算 fileId
        fs.writeFileSync(audioFile, 'initial-bytes-updated-with-tags');
        const stats2 = fs.statSync(audioFile);
        const ok = manager.updateTrackInCache(audioFile, {title: 'RADIANT FORCE'}, stats2);
        expect(ok).toBe(true);
        const updated = manager.getAllTracks()[0];

        expect(updated.fileId).not.toBe(oldFileId);
        const updatedPlaylist = manager.getPlaylistById(playlist.id);
        expect(updatedPlaylist.trackIds).toEqual([updated.fileId]);

        // 按指定搜索范围检索
        expect(manager.searchTracks('藤間仁', ['arranger'])).toHaveLength(1);
        expect(manager.searchTracks('藤間仁', ['title'])).toHaveLength(0);
        expect(manager.searchTracks('近藤久芳', ['mixer'])).toHaveLength(1);
    });

    it('升级 metadataVersion 后不再重复判定为待升级，且能清空被外部删除的 year/genre 字段', async () => {
        const dir = createTempDir();
        const manager = new LibraryCacheManager();
        manager.cacheFilePath = path.join(dir, 'music-library-cache.json');
        const audioFile = path.join(dir, 'legacy.opus');
        fs.writeFileSync(audioFile, 'opus-bytes');
        const stats = fs.statSync(audioFile);

        manager.addTrack({
            filePath: audioFile,
            fileName: 'legacy.opus',
            title: 'Old Title',
            artist: 'Old Artist',
            album: 'Old Album',
            year: 2020,
            genre: 'Pop',
            duration: 180,
            metadataVersion: 1
        }, audioFile, stats);

        const firstValidation = await manager.validateCachedTracks();
        expect(firstValidation.outdatedMetadata).toHaveLength(1);

        manager.updateTrackInCache(audioFile, {
            title: 'legacy',
            artist: '未知艺术家',
            album: '未知专辑',
            year: undefined,
            genre: undefined,
            metadataVersion: CURRENT_METADATA_VERSION
        }, stats);

        const upgraded = manager.getTrackByPath(audioFile);
        expect(upgraded.metadataVersion).toBe(CURRENT_METADATA_VERSION);
        expect(upgraded.year).toBeUndefined();
        expect(upgraded.genre).toBeUndefined();
        expect(upgraded.album).toBe('未知专辑');

        const secondValidation = await manager.validateCachedTracks();
        expect(secondValidation.outdatedMetadata).toHaveLength(0);

        // .opus 文件应通过音频安全白名单校验
        expect(() => assertReadableAudioFilePath(audioFile)).not.toThrow();
    });

    it('缺少 Python/Mutagen 时，MP3 写入扩展标签应明确报错而不是静默忽略', async () => {
        const dir = createTempDir();
        const mp3File = path.join(dir, 'track.mp3');
        fs.writeFileSync(mp3File, 'fake-mp3');

        const handler = new MetadataHandler();
        handler.initialized = true;
        handler.pythonPath = null;
        handler.useExecutable = false;
        handler.scriptAvailable = false;

        const res = await handler.updateMetadata(mp3File, {
            title: 'Song',
            artists: ['A', 'B'],
            arranger: ['Arr'],
            vocalTypeTag: 'vocal'
        });

        expect(res.success).toBe(false);
        expect(res.errorType).toBe('mutagen_required');
    });
});
