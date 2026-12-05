// 剪映草稿导出：把时间线写成剪映专业版（及 CapCut 桌面版）能打开的草稿文件夹（draft_content.json + draft_meta_info.json）。
// 时间单位为微秒；位置以画布中心为原点、半个画布为 1，y 向上为正。素材用绝对路径引用，草稿只记录结构，不复制文件。
// 写入的内容：视频 / 图片 / 音频片段（入出点、变速、音量、位置缩放旋转、不透明度、模糊背景）与文字（字号、颜色、描边、位置）。
// 不写入：转场、特效、蒙版、关键帧、LUT 与调色——在剪映里补。

import type { VideoClip, VideoDoc, VideoText } from "./types";
import { clipLength, placeAll } from "./videoModel";

export interface SourceInfo { duration: number | null; width: number | null; height: number | null }

const us = (seconds: number) => Math.max(0, Math.round(seconds * 1e6));
const newId = () => crypto.randomUUID().toUpperCase();
const rgb = (hex: string) => {
  const value = parseInt(/^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "ffffff", 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255].map(item => Math.round(item * 1000) / 1000);
};
/** 素材的绝对路径；Windows 工作区用反斜杠。 */
const join = (directory: string, path: string) => {
  const full = `${directory.replace(/[\\/]+$/, "")}/${path}`;
  return /^[A-Za-z]:/.test(directory) ? full.replace(/\//g, "\\") : full.replace(/\\/g, "/");
};

function clipSettings(alpha = 1, x = 0, y = 0, scale = 1, rotation = 0) {
  return { alpha, flip: { horizontal: false, vertical: false }, rotation, scale: { x: scale, y: scale }, transform: { x, y } };
}

function segment(materialId: string, target: { start: number; duration: number }, source: { start: number; duration: number } | null, extra: string[], options: { speed?: number; volume?: number; clip?: ReturnType<typeof clipSettings> | null; render?: number }) {
  return {
    id: newId(), material_id: materialId,
    target_timerange: { start: us(target.start), duration: us(target.duration) },
    source_timerange: source && { start: us(source.start), duration: us(source.duration) },
    speed: options.speed ?? 1, volume: options.volume ?? 1, last_nonzero_volume: 1,
    extra_material_refs: extra, clip: options.clip ?? null,
    uniform_scale: options.clip ? { on: true, value: 1 } : null,
    render_index: options.render ?? 0, track_render_index: 0, track_attribute: 0, visible: true, reverse: false,
    enable_adjust: true, enable_color_curves: true, enable_color_wheels: true, enable_lut: true, enable_adjust_mask: false, enable_color_match_adjust: false, enable_color_correct_adjust: false,
    enable_hsl: false, enable_smart_color_adjust: false, enable_video_mask: true,
    common_keyframes: [], keyframe_refs: [], cartoon: false, intensifies_audio: false, is_placeholder: false, is_tone_modify: false,
    template_id: "", template_scene: "default", group_id: "", caption_info: null, desc: "", digital_human_template_group_id: "",
    hdr_settings: options.clip ? { intensity: 1, mode: 1, nits: 1000 } : null, responsive_layout: { enable: false, horizontal_pos_layout: 0, size_layout: 0, target_follow: "", vertical_pos_layout: 0 },
    lyric_keyframes: null, raw_segment_id: "", state: 0, source: "segmentsourcenormal",
  };
}

function textContent(text: VideoText, size: number) {
  const style = text.style;
  return JSON.stringify({
    text: text.text,
    styles: [{
      fill: { alpha: 1, content: { render_type: "solid", solid: { alpha: 1, color: rgb(style.color) } } },
      font: { id: "", path: "" },
      size,
      bold: style.bold,
      italic: style.italic,
      underline: style.decoration === "underline",
      range: [0, [...text.text].length],
      ...(style.strokeWidth > 0 && { strokes: [{ content: { render_type: "solid", solid: { alpha: 1, color: rgb(style.stroke) } }, width: Math.min(0.2, style.strokeWidth / 200) }] }),
    }],
  });
}

/** 生成草稿：返回 draft_content.json 与 draft_meta_info.json 的内容。`sources`：每个素材文件的时长与尺寸。 */
export function docToJianying(doc: VideoDoc, directory: string, name: string, sources: Map<string, SourceInfo>) {
  const places = placeAll(doc);
  const materials = { videos: [] as object[], audios: [] as object[], texts: [] as object[], speeds: [] as object[], canvases: [] as object[], sound_channel_mappings: [] as object[], material_animations: [] as object[], vocal_separations: [] as object[], beats: [] as object[] };
  const videoMaterials = new Map<string, string>();
  const audioMaterials = new Map<string, string>();
  const tracks: object[] = [];
  let total = 0;

  const videoMaterial = (clip: VideoClip) => {
    let id = videoMaterials.get(clip.src);
    if (id) return id;
    id = newId();
    const info = sources.get(clip.src);
    const photo = clip.kind === "image";
    materials.videos.push({
      id, type: photo ? "photo" : "video", path: join(directory, clip.src), material_name: clip.src.slice(clip.src.lastIndexOf("/") + 1),
      duration: photo ? 10800000000 : us(info?.duration ?? clip.srcDuration ?? clip.out), width: info?.width ?? clip.width ?? doc.width, height: info?.height ?? clip.height ?? doc.height,
      category_name: "local", category_id: "", check_flag: 63487, crop: { lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1, upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0 },
      crop_ratio: "free", crop_scale: 1, extra_type_option: 0, has_audio: !photo, local_material_id: "", media_path: "", source_platform: 0, stable: null, matting: null,
    });
    videoMaterials.set(clip.src, id);
    return id;
  };
  const audioMaterial = (clip: VideoClip) => {
    let id = audioMaterials.get(clip.src);
    if (id) return id;
    id = newId();
    materials.audios.push({ id, type: "extract_music", path: join(directory, clip.src), name: clip.src.slice(clip.src.lastIndexOf("/") + 1), duration: us(sources.get(clip.src)?.duration ?? clip.srcDuration ?? clip.out), category_name: "local", check_flag: 1, local_material_id: "", music_id: newId(), source_platform: 0, wave_points: [] });
    audioMaterials.set(clip.src, id);
    return id;
  };
  const helpers = (clip: VideoClip, picture: boolean) => {
    const speed = { id: newId(), type: "speed", mode: 0, speed: clip.speed ?? 1, curve_speed: null };
    materials.speeds.push(speed);
    const refs = [speed.id];
    if (picture) {
      const canvas = clip.fit === "blur" ? { id: newId(), type: "canvas_blur", blur: 0.375, color: "", image: "", image_id: "", image_name: "", album_image: "", source_platform: 0, team_id: "" }
        : { id: newId(), type: "canvas_color", blur: 0, color: doc.background, image: "", image_id: "", image_name: "", album_image: "", source_platform: 0, team_id: "" };
      materials.canvases.push(canvas);
      refs.push(canvas.id);
    }
    const mapping = { id: newId(), type: "", audio_channel_mapping: 0, is_config_open: false };
    materials.sound_channel_mappings.push(mapping);
    refs.push(mapping.id);
    return refs;
  };

  // 剪映的轨道自下而上叠放：先写 V1，再写更上层的视频轨。
  const videoTracks = doc.tracks.filter(track => track.kind === "video").reverse();
  videoTracks.forEach((track, layer) => {
    const segments = doc.clips.filter(clip => clip.track === track.id && clip.kind !== "effect" && !clip.hidden).sort((a, b) => places.get(a.id)!.start - places.get(b.id)!.start).map(clip => {
      const place = places.get(clip.id)!;
      const length = clipLength(clip);
      total = Math.max(total, place.start + length);
      const still = clip.kind === "image";
      const settings = clipSettings(clip.opacity ?? 1, (clip.x ?? 0.5) * 2 - 1, 1 - (clip.y ?? 0.5) * 2, clip.scale ?? 1, clip.rotation ?? 0);
      return segment(videoMaterial(clip), { start: place.start, duration: length }, { start: still ? 0 : clip.in, duration: still ? length : clip.out - clip.in }, helpers(clip, true),
        { speed: still ? 1 : clip.speed ?? 1, volume: clip.muted || track.muted ? 0 : clip.volume ?? 1, clip: settings, render: layer });
    });
    if (segments.length) tracks.push({ id: newId(), type: "video", attribute: track.hidden ? 1 : 0, flag: layer ? 2 : 0, is_default_name: true, name: "", segments });
  });

  for (const track of doc.tracks.filter(item => item.kind === "audio")) {
    const segments = doc.clips.filter(clip => clip.track === track.id && !clip.hidden).sort((a, b) => places.get(a.id)!.start - places.get(b.id)!.start).map(clip => {
      const place = places.get(clip.id)!;
      const length = clipLength(clip);
      total = Math.max(total, place.start + length);
      return segment(audioMaterial(clip), { start: place.start, duration: length }, { start: clip.in, duration: clip.out - clip.in }, helpers(clip, false), { speed: clip.speed ?? 1, volume: clip.muted || track.muted ? 0 : clip.volume ?? 1 });
    });
    if (segments.length) tracks.push({ id: newId(), type: "audio", attribute: track.muted ? 1 : 0, flag: 0, is_default_name: true, name: "", segments });
  }

  doc.tracks.filter(item => item.kind === "text").reverse().forEach((track, layer) => {
    const segments = doc.texts.filter(text => text.track === track.id && !text.hidden && text.text.trim()).sort((a, b) => a.start - b.start).map(text => {
      total = Math.max(total, text.start + text.duration);
      // 剪映字号 6 约等于本工程（画面高度百分比）的 4。
      const size = Math.round(text.style.size * 1.5 * 10) / 10;
      const id = newId();
      materials.texts.push({
        id, type: "text", content: textContent(text, size), alignment: text.style.align === "left" ? 0 : text.style.align === "right" ? 2 : 1,
        font_size: size, text_size: 30, line_spacing: 0.02, letter_spacing: (text.style.letterSpacing ?? 0) / 100, typesetting: 0, check_flag: 7,
        background_alpha: text.style.backgroundOpacity, background_color: text.style.backgroundOpacity > 0 ? text.style.background : "", background_style: text.style.backgroundOpacity > 0 ? 1 : 0,
        border_color: text.style.strokeWidth > 0 ? text.style.stroke : "", border_width: Math.min(0.2, text.style.strokeWidth / 200), has_shadow: text.style.shadow, global_alpha: 1,
        fixed_width: -1, fixed_height: -1, line_max_width: text.style.maxWidth, force_apply_line_max_width: false, words: { end_time: [], start_time: [], text: [] },
      });
      const animation = { id: newId(), type: "sticker_animation", animations: [], multi_language_current: "none" };
      materials.material_animations.push(animation);
      return segment(id, { start: text.start, duration: text.duration }, null, [animation.id], { clip: clipSettings(1, text.style.x * 2 - 1, 1 - text.style.y * 2), render: 14000 + layer });
    });
    if (segments.length) tracks.push({ id: newId(), type: "text", attribute: 0, flag: 0, is_default_name: true, name: "", segments });
  });

  const id = newId();
  const now = Date.now();
  const duration = us(total);
  const content = {
    id, name, duration, fps: doc.fps, version: 360000, new_version: "110.0.0", source: "default", color_space: 0, create_time: 0, update_time: 0,
    canvas_config: { width: doc.width, height: doc.height, ratio: "original" },
    config: { adjust_max_index: 1, attachment_info: [], combination_max_index: 1, export_range: null, extract_audio_last_index: 1, lyrics_recognition_id: "", lyrics_sync: true, lyrics_taskinfo: [], maintrack_adsorb: true, material_save_mode: 0, original_sound_last_index: 1, record_audio_last_index: 1, sticker_max_index: 1, subtitle_recognition_id: "", subtitle_sync: true, subtitle_taskinfo: [], system_font_list: [], video_mute: false, zoom_info_params: null },
    cover: null, extra_info: null, free_render_index_mode_on: false, group_container: null, keyframe_graph_list: [],
    keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    last_modified_platform: { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" },
    platform: { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" },
    materials: {
      ...materials, adjust_masks: [], ai_translates: [], audio_balances: [], audio_effects: [], audio_fades: [], audio_track_indexes: [], chromas: [], color_curves: [], digital_humans: [], drafts: [], effects: [],
      flowers: [], green_screens: [], handwrites: [], hsl: [], images: [], log_color_wheels: [], loudnesses: [], manual_deformations: [], masks: [], material_colors: [], multi_language_refs: [], placeholders: [],
      plugin_effects: [], primary_color_wheels: [], realtime_denoises: [], shapes: [], smart_crops: [], smart_relights: [], stickers: [], tail_leaders: [], text_templates: [], time_marks: [], transitions: [],
      video_effects: [], video_trackings: [], vocal_beautifys: [],
    },
    mutable_config: null, relationships: [], render_index_track_mode_on: false, retouch_cover: null, static_cover_image_path: "", time_marks: null, tracks,
  };
  const meta = {
    draft_id: id, draft_name: name, draft_fold_path: "", draft_root_path: "", draft_cover: "", draft_removable_storage_device: "", draft_type: "",
    draft_is_ai_shorts: false, draft_is_article_video_draft: false, draft_is_from_deeplink: "false", draft_is_invisible: false, draft_need_rename_folder: false, draft_new_version: "", draft_segment_extra_info: [], draft_timeline_materials_size_: 0,
    draft_materials: [{ type: 0, value: [] }, { type: 1, value: [] }, { type: 2, value: [] }, { type: 3, value: [] }, { type: 6, value: [] }, { type: 7, value: [] }, { type: 8, value: [] }],
    draft_materials_copied_info: [], draft_cloud_last_action_download: false, draft_cloud_purchase_info: "", draft_cloud_template_id: "", draft_cloud_tutorial_info: "", draft_cloud_videocut_purchase_info: "",
    tm_draft_create: now * 1000, tm_draft_modified: now * 1000, tm_draft_removed: 0, tm_duration: duration,
  };
  return { content: JSON.stringify(content), meta: JSON.stringify(meta) };
}
