"""
音频元数据编辑器
支持 FLAC / M4A(MP4) / OGG(Vorbis/FLAC) / Opus / MP3 / WAV 多值扩展标签读写
"""

import argparse
import base64
import json
import os
import sys
import traceback

# 设置标准输出编码为 UTF-8
if sys.platform == 'win32':
    import codecs
    sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer, 'strict')
    sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer, 'strict')

try:
    from mutagen import File
    from mutagen.flac import FLAC, Picture
    from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm, AtomDataType
    from mutagen.oggvorbis import OggVorbis
    from mutagen.oggflac import OggFLAC
    from mutagen.oggopus import OggOpus
    from mutagen.mp3 import MP3
    from mutagen.wave import WAVE
    from mutagen.id3 import (
        APIC,
        IPLS,
        TALB,
        TCOM,
        TCON,
        TDRC,
        TEXT,
        TIPL,
        TIT2,
        TLAN,
        TPE1,
        TXXX,
    )
except ImportError as e:
    print(json.dumps({
        "success": False,
        "error": f"缺少必要的Python库: {str(e)}。请安装mutagen: pip install mutagen",
        "error_type": "import_error"
    }), file=sys.stderr)
    sys.exit(1)


def log_debug(message):
    print(f"DEBUG: {message}", file=sys.stderr)


def detect_audio_format(file_path):
    try:
        audio_file = File(file_path)
        if audio_file is None:
            return None

        file_type = type(audio_file).__name__
        log_debug(f"检测到音频格式: {file_type}")
        return file_type
    except Exception as e:
        log_debug(f"格式检测失败: {str(e)}")
        return None


def normalize_string_list(value):
    """归一化多值字符串列表（去空白、去重、保序）"""
    if value is None:
        return []
    if isinstance(value, str):
        items = [value]
    elif isinstance(value, (list, tuple)):
        items = value
    else:
        return []

    result = []
    seen = set()
    for item in items:
        if item is None:
            continue
        cleaned = str(item).strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return result


def normalize_language(value):
    if value is None:
        return ""
    return str(value).strip().lower()


def normalize_vocal_type_tag(value):
    if value is None:
        return ""
    cleaned = str(value).strip().lower()
    if cleaned in ("vocal", "instrumental"):
        return cleaned
    return ""


def load_cover_data(metadata):
    cover_data = None

    # 从文件加载封面数据
    if metadata.get('cover_file'):
        try:
            cover_file_path = metadata['cover_file']
            log_debug(f"从文件加载封面数据: {cover_file_path}")

            if os.path.exists(cover_file_path):
                with open(cover_file_path, 'rb') as f:
                    cover_data = f.read()
                log_debug(f"成功加载封面文件，大小: {len(cover_data)} 字节")
            else:
                log_debug(f"封面文件不存在: {cover_file_path}")
        except Exception as e:
            log_debug(f"加载封面文件失败: {str(e)}")

    # base64数据
    elif metadata.get('cover_data'):
        try:
            cover_data = base64.b64decode(metadata['cover_data'])
            log_debug(f"从base64加载封面数据，大小: {len(cover_data)} 字节")
        except Exception as e:
            log_debug(f"解码base64封面数据失败: {str(e)}")

    return cover_data


def _set_vorbis_tag(audio, key, values):
    if values:
        audio[key] = values
    elif key in audio:
        del audio[key]


def _apply_vorbis_metadata(audio, metadata):
    """通用 Vorbis Comment 写入逻辑（适用于 FLAC / OggVorbis / OggFLAC / OggOpus）"""
    if metadata.get('title'):
        audio['TITLE'] = [str(metadata['title']).strip()]
    if metadata.get('artist'):
        audio['ARTIST'] = [str(metadata['artist']).strip()]
    if 'album' in metadata:
        album = str(metadata['album'] or '').strip()
        _set_vorbis_tag(audio, 'ALBUM', [album] if album else [])
    if 'year' in metadata:
        year = str(metadata['year'] or '').strip()
        _set_vorbis_tag(audio, 'DATE', [year] if year else [])
    if 'genre' in metadata:
        genre = str(metadata['genre'] or '').strip()
        _set_vorbis_tag(audio, 'GENRE', [genre] if genre else [])

    # 扩展多值标签
    if 'artists' in metadata:
        _set_vorbis_tag(audio, 'ARTISTS', normalize_string_list(metadata['artists']))
    if 'composer' in metadata:
        _set_vorbis_tag(audio, 'COMPOSER', normalize_string_list(metadata['composer']))
    if 'lyricist' in metadata:
        _set_vorbis_tag(audio, 'LYRICIST', normalize_string_list(metadata['lyricist']))
    if 'arranger' in metadata:
        _set_vorbis_tag(audio, 'ARRANGER', normalize_string_list(metadata['arranger']))
    if 'mixer' in metadata:
        _set_vorbis_tag(audio, 'MIXER', normalize_string_list(metadata['mixer']))
    if 'language' in metadata:
        lang = normalize_language(metadata['language'])
        _set_vorbis_tag(audio, 'LANGUAGE', [lang] if lang else [])
    if 'vocalTypeTag' in metadata:
        vt = normalize_vocal_type_tag(metadata['vocalTypeTag'])
        _set_vorbis_tag(audio, 'VOCAL_TYPE', [vt] if vt else [])


def update_flac_metadata(file_path, metadata):
    try:
        audio = FLAC(file_path)
        _apply_vorbis_metadata(audio, metadata)

        # 处理封面
        cover_data = load_cover_data(metadata)
        if cover_data:
            try:
                audio.clear_pictures()
                picture = Picture()
                picture.type = 3  # Cover (front)
                picture.mime = 'image/jpeg'
                picture.desc = 'Album Cover'
                picture.data = cover_data
                audio.add_picture(picture)
                log_debug("FLAC封面更新成功")
            except Exception as e:
                log_debug(f"FLAC封面更新失败: {str(e)}")

        audio.save()
        return True
    except Exception as e:
        log_debug(f"FLAC元数据更新失败: {str(e)}")
        return False


def _set_mp4_freeform(audio, key, values, alias_keys=None):
    """大小写不敏感地写入或清除 MP4 FreeForm 自定义原子及其别名"""
    target_lowers = {key.lower()}
    if alias_keys:
        target_lowers.update(alias.lower() for alias in alias_keys)
    for existing_key in list(audio.keys()):
        if existing_key.lower() in target_lowers and (not values or existing_key != key):
            del audio[existing_key]
    if values:
        audio[key] = [
            MP4FreeForm(v.encode('utf-8'), dataformat=AtomDataType.UTF8)
            for v in values
        ]


def update_mp4_metadata(file_path, metadata):
    """更新M4A/MP4元数据"""
    try:
        audio = MP4(file_path)

        # 基本元数据
        if metadata.get('title'):
            audio['\xa9nam'] = [str(metadata['title']).strip()]
        if metadata.get('artist'):
            audio['\xa9ART'] = [str(metadata['artist']).strip()]
        if 'album' in metadata:
            album = str(metadata['album'] or '').strip()
            if album:
                audio['\xa9alb'] = [album]
            elif '\xa9alb' in audio:
                del audio['\xa9alb']
        if 'year' in metadata:
            year = str(metadata['year'] or '').strip()
            if year:
                audio['\xa9day'] = [year]
            elif '\xa9day' in audio:
                del audio['\xa9day']
        if 'genre' in metadata:
            genre = str(metadata['genre'] or '').strip()
            if genre:
                audio['\xa9gen'] = [genre]
            elif '\xa9gen' in audio:
                del audio['\xa9gen']

        # 扩展多值标签（对齐 MusicBrainz Picard 3.0.5 与 Vocalcite 契约）
        if 'artists' in metadata:
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:ARTISTS',
                normalize_string_list(metadata['artists']),
                alias_keys=['----:com.apple.iTunes:artists']
            )
        if 'composer' in metadata:
            composers = normalize_string_list(metadata['composer'])
            if composers:
                audio['\xa9wrt'] = composers
            elif '\xa9wrt' in audio:
                del audio['\xa9wrt']
            _set_mp4_freeform(audio, '----:com.apple.iTunes:COMPOSER', [])
        if 'lyricist' in metadata:
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:LYRICIST',
                normalize_string_list(metadata['lyricist']),
                alias_keys=['----:com.apple.iTunes:lyricist']
            )
        if 'arranger' in metadata:
            # Picard 在 M4A 中使用小写 arranger
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:arranger',
                normalize_string_list(metadata['arranger']),
                alias_keys=['----:com.apple.iTunes:ARRANGER']
            )
        if 'mixer' in metadata:
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:MIXER',
                normalize_string_list(metadata['mixer']),
                alias_keys=['----:com.apple.iTunes:mixer']
            )
        if 'language' in metadata:
            lang = normalize_language(metadata['language'])
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:LANGUAGE',
                [lang] if lang else [],
                alias_keys=['----:com.apple.iTunes:language']
            )
        if 'vocalTypeTag' in metadata:
            vt = normalize_vocal_type_tag(metadata['vocalTypeTag'])
            _set_mp4_freeform(
                audio,
                '----:com.apple.iTunes:VOCAL_TYPE',
                [vt] if vt else [],
                alias_keys=['----:com.apple.iTunes:vocal_type']
            )

        # 处理封面
        cover_data = load_cover_data(metadata)
        if cover_data:
            try:
                audio['covr'] = [MP4Cover(cover_data, MP4Cover.FORMAT_JPEG)]
                log_debug("MP4封面更新成功")
            except Exception as e:
                log_debug(f"MP4封面更新失败: {str(e)}")

        audio.save()
        return True
    except Exception as e:
        log_debug(f"MP4元数据更新失败: {str(e)}")
        return False


def update_ogg_metadata(file_path, metadata, format_type):
    """更新 OggVorbis / OggFLAC / OggOpus 元数据"""
    try:
        if format_type == 'OggOpus':
            audio = OggOpus(file_path)
        elif format_type == 'OggFLAC':
            audio = OggFLAC(file_path)
        else:
            audio = OggVorbis(file_path)

        _apply_vorbis_metadata(audio, metadata)
        audio.save()
        return True
    except Exception as e:
        log_debug(f"{format_type}元数据更新失败: {str(e)}")
        return False


def _set_id3_txxx(tags, desc, values):
    """大小写不敏感地替换或删除 TXXX 帧"""
    target_lower = desc.lower()
    keys_to_remove = [
        k for k in list(tags.keys())
        if k.startswith('TXXX:') and k[5:].lower() == target_lower
    ]
    for k in keys_to_remove:
        del tags[k]

    if values:
        tags.add(TXXX(encoding=3, desc=desc, text=values))


def _update_id3_tipl(tags, arrangers=None, mixers=None):
    """仅更新 TIPL 中指定的 arranger/mix 角色，保留其他角色条目"""
    existing_people = []
    if 'TIPL' in tags:
        existing_people = list(tags['TIPL'].people)

    updated_people = []
    for pair in existing_people:
        if not isinstance(pair, (list, tuple)) or len(pair) < 2:
            continue
        role_lower = str(pair[0]).strip().lower()
        if arrangers is not None and role_lower == 'arranger':
            continue
        if mixers is not None and role_lower in ('mix', 'mixer'):
            continue
        updated_people.append((str(pair[0]), str(pair[1])))

    if arrangers is not None:
        for person in arrangers:
            updated_people.append(('arranger', person))
    if mixers is not None:
        for person in mixers:
            updated_people.append(('mix', person))

    if updated_people:
        tags.setall('TIPL', [TIPL(encoding=3, people=updated_people)])
    else:
        tags.delall('TIPL')

    # 同步清理旧版 ID3v2.3 IPLS 中对应的 arranger/mix 角色，防止回读残留旧值
    if 'IPLS' in tags:
        remaining_ipls = []
        for pair in list(tags['IPLS'].people):
            if not isinstance(pair, (list, tuple)) or len(pair) < 2:
                continue
            role_lower = str(pair[0]).strip().lower()
            if arrangers is not None and role_lower == 'arranger':
                continue
            if mixers is not None and role_lower in ('mix', 'mixer'):
                continue
            remaining_ipls.append((str(pair[0]), str(pair[1])))
        if remaining_ipls:
            tags.setall('IPLS', [IPLS(encoding=3, people=remaining_ipls)])
        else:
            tags.delall('IPLS')


def _apply_id3_metadata(tags, metadata):
    """通用 ID3v2.4 写入逻辑（适用于 MP3 与 WAV）"""
    if metadata.get('title'):
        tags.setall('TIT2', [TIT2(encoding=3, text=[str(metadata['title']).strip()])])
    if metadata.get('artist'):
        tags.setall('TPE1', [TPE1(encoding=3, text=[str(metadata['artist']).strip()])])
    if 'album' in metadata:
        album = str(metadata['album'] or '').strip()
        if album:
            tags.setall('TALB', [TALB(encoding=3, text=[album])])
        else:
            tags.delall('TALB')
    if 'year' in metadata:
        year = str(metadata['year'] or '').strip()
        if year:
            tags.setall('TDRC', [TDRC(encoding=3, text=[year])])
        else:
            tags.delall('TDRC')
    if 'genre' in metadata:
        genre = str(metadata['genre'] or '').strip()
        if genre:
            tags.setall('TCON', [TCON(encoding=3, text=[genre])])
        else:
            tags.delall('TCON')

    # 扩展多值标签
    if 'artists' in metadata:
        _set_id3_txxx(tags, 'ARTISTS', normalize_string_list(metadata['artists']))
    if 'composer' in metadata:
        composers = normalize_string_list(metadata['composer'])
        if composers:
            tags.setall('TCOM', [TCOM(encoding=3, text=composers)])
        else:
            tags.delall('TCOM')
        _set_id3_txxx(tags, 'COMPOSER', [])
    if 'lyricist' in metadata:
        lyricists = normalize_string_list(metadata['lyricist'])
        if lyricists:
            tags.setall('TEXT', [TEXT(encoding=3, text=lyricists)])
        else:
            tags.delall('TEXT')
        _set_id3_txxx(tags, 'LYRICIST', [])

    arrangers = normalize_string_list(metadata['arranger']) if 'arranger' in metadata else None
    mixers = normalize_string_list(metadata['mixer']) if 'mixer' in metadata else None
    if arrangers is not None or mixers is not None:
        _update_id3_tipl(tags, arrangers=arrangers, mixers=mixers)
    if arrangers is not None:
        _set_id3_txxx(tags, 'ARRANGER', [])
    if mixers is not None:
        _set_id3_txxx(tags, 'MIXER', [])

    if 'language' in metadata:
        lang = normalize_language(metadata['language'])
        if lang:
            tags.setall('TLAN', [TLAN(encoding=3, text=[lang])])
        else:
            tags.delall('TLAN')
        _set_id3_txxx(tags, 'LANGUAGE', [])
    if 'vocalTypeTag' in metadata:
        vt = normalize_vocal_type_tag(metadata['vocalTypeTag'])
        _set_id3_txxx(tags, 'VOCAL_TYPE', [vt] if vt else [])

    # 处理封面
    cover_data = load_cover_data(metadata)
    if cover_data:
        try:
            tags.delall('APIC')
            tags.add(APIC(
                encoding=3,
                mime='image/jpeg',
                type=3,
                desc='Cover',
                data=cover_data
            ))
            log_debug("ID3封面更新成功")
        except Exception as e:
            log_debug(f"ID3封面更新失败: {str(e)}")


def update_mp3_metadata(file_path, metadata):
    try:
        audio = MP3(file_path)
        if audio.tags is None:
            audio.add_tags()
        _apply_id3_metadata(audio.tags, metadata)
        audio.save(v2_version=4)
        return True
    except Exception as e:
        log_debug(f"MP3元数据更新失败: {str(e)}")
        return False


def update_wav_metadata(file_path, metadata):
    try:
        audio = WAVE(file_path)
        if audio.tags is None:
            audio.add_tags()
        _apply_id3_metadata(audio.tags, metadata)
        audio.save()
        return True
    except Exception as e:
        log_debug(f"WAV元数据更新失败: {str(e)}")
        return False


def update_metadata(file_path, metadata):
    if not os.path.exists(file_path):
        return False, "文件不存在"

    format_type = detect_audio_format(file_path)
    if not format_type:
        return False, "无法识别的音频格式"
    log_debug(f"处理文件: {file_path}, 格式: {format_type}")

    if format_type == 'FLAC':
        success = update_flac_metadata(file_path, metadata)
    elif format_type in ['MP4', 'M4A']:
        success = update_mp4_metadata(file_path, metadata)
    elif format_type in ['OggVorbis', 'OggFLAC', 'OggOpus']:
        success = update_ogg_metadata(file_path, metadata, format_type)
    elif format_type == 'MP3':
        success = update_mp3_metadata(file_path, metadata)
    elif format_type == 'WAVE':
        success = update_wav_metadata(file_path, metadata)
    else:
        return False, f"不支持的音频格式: {format_type}"

    if success:
        return True, "元数据更新成功"
    else:
        return False, "元数据更新失败"


def load_metadata_from_file(metadata_file_path):
    try:
        with open(metadata_file_path, 'r', encoding='utf-8') as f:
            metadata = json.load(f)
        log_debug(f"从文件加载元数据: {metadata_file_path}")
        return metadata
    except Exception as e:
        log_debug(f"加载元数据文件失败: {str(e)}")
        raise


def main():
    parser = argparse.ArgumentParser(description='音频元数据编辑器')
    parser.add_argument('file_path', help='音频文件路径')
    parser.add_argument('metadata_source', nargs='?', help='元数据JSON字符串或--metadata-file参数')
    parser.add_argument('--metadata-file', help='元数据JSON文件路径')

    try:
        args = parser.parse_args()

        if args.metadata_file:
            metadata = load_metadata_from_file(args.metadata_file)
            log_debug(f"使用元数据文件: {args.metadata_file}")
        elif args.metadata_source:
            metadata = json.loads(args.metadata_source)
            log_debug("使用命令行元数据参数")
        else:
            raise ValueError("必须提供元数据JSON字符串或--metadata-file参数")

        log_debug(f"处理文件: {args.file_path}")
        log_debug(f"元数据内容: {metadata}")

        success, message = update_metadata(args.file_path, metadata)
        result = {
            "success": success,
            "message": message,
            "file_path": args.file_path
        }
        print(json.dumps(result, ensure_ascii=False))

    except json.JSONDecodeError as e:
        print(json.dumps({
            "success": False,
            "error": f"JSON解析错误: {str(e)}",
            "error_type": "json_error"
        }))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({
            "success": False,
            "error": f"处理错误: {str(e)}",
            "error_type": "processing_error",
            "traceback": traceback.format_exc()
        }))
        sys.exit(1)


if __name__ == "__main__":
    main()
