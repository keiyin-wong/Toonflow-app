<template>
  <section ref="panelElement" class="videoPanel" aria-label="剪辑工作区" :class="{ resizing, readOnly: !!lockHolder }">
    <div class="videoHead">
      <el-popover v-model:visible="projectListVisible" trigger="click" placement="bottom-start" :width="300" :showArrow="false">
        <template #reference>
          <el-button class="projectTrigger" text :loading="loadingProject">
            <icon-movie :size="16" />&nbsp;<span class="projectName">{{ projectPath ? projectName : translate("选择剪辑工程") }}</span><icon-chevron-down :size="14" />
          </el-button>
        </template>
        <div class="projectPicker">
          <div class="pickerToolbar">
            <span>剪辑工程</span>
            <span class="spacer" />
            <el-button size="small" text title="刷新" @click="loadProjects"><icon-refresh :size="14" /></el-button>
            <el-button size="small" type="primary" @click="newProject"><icon-plus :size="14" />&nbsp;新建</el-button>
          </div>
          <div v-if="!projects" class="pickerEmpty">正在读取…</div>
          <div v-else-if="!projects.length" class="pickerEmpty">工作区还没有剪辑工程</div>
          <div v-for="item in projects ?? []" :key="item.path" class="projectRow" :class="{ active: item.path === projectPath }" :title="item.path" @click="openProject(item.path)">
            <icon-movie :size="15" />
            <span class="projectRowName">{{ item.name }}</span>
            <el-button size="small" text title="重命名" @click.stop="renameProject(item.path)"><icon-pencil :size="13" /></el-button>
            <el-button size="small" text title="删除工程文件" @click.stop="deleteProject(item.path)"><icon-trash :size="13" /></el-button>
          </div>
        </div>
      </el-popover>
      <span v-if="projectPath" class="saveState" :class="saveState">{{ saveLabel }}</span>
      <span v-if="busy" class="headNote">{{ busy }}</span>
      <button v-if="recording" class="recordBadge" title="停止录音：配音会放到音频轨上" @click="recording.stop()">● REC {{ recordingClock }}</button>
      <span v-if="note" class="headNote">
        {{ note.text }}
        <el-button v-if="note.path" size="small" text @click="reveal(note.path)">在文件夹中显示</el-button>
        <button class="headIcon" title="关闭" @click="note = null"><icon-x :size="13" /></button>
      </span>
      <span class="spacer" />
      <span v-if="exportState" class="exportBadge" :class="exportState.state" :title="exportState.output">
        <template v-if="exportState.state === 'running'">
          <span class="progressBar"><span :style="{ width: `${Math.round(exportState.progress * 100)}%` }" /></span>
          导出中 {{ Math.round(exportState.progress * 100) }}%
          <el-button size="small" text @click="exportState.controller?.abort()">取消</el-button>
        </template>
        <template v-else-if="exportState.state === 'done'">
          ✓ {{ fileName(exportState.output) }}
          <el-button size="small" text @click="playOutput(exportState.output)">播放</el-button>
          <el-button size="small" text @click="reveal(exportState.output)">在文件夹中显示</el-button>
          <span v-if="exportState.qa === 'running'" class="qaBadge">质检中…</span>
          <el-popover v-else-if="exportState.qa && typeof exportState.qa === 'object'" placement="bottom-end" :width="380" trigger="click">
            <template #reference>
              <el-button size="small" text :type="'issues' in exportState.qa ? (exportState.qa.issues.some(issue => issue.level === 'error') ? 'danger' : exportState.qa.issues.length ? 'warning' : 'success') : 'danger'">
                {{ "issues" in exportState.qa ? (exportState.qa.issues.length ? `质检 ${exportState.qa.issues.length} 个问题` : "质检通过") : "质检失败" }}
              </el-button>
            </template>
            <div v-if="'issues' in exportState.qa" class="qaList">
              <p class="qaHead">响度 {{ exportState.qa.lufs ?? "无声" }}{{ exportState.qa.lufs !== null ? " LUFS" : "" }} · 真峰值 {{ exportState.qa.peak ?? "—" }}{{ exportState.qa.peak !== null ? " dBTP" : "" }}</p>
              <p v-if="!exportState.qa.issues.length">没有发现黑场、冻帧、长时间无声或响度问题。</p>
              <p v-for="(issue, index) in exportState.qa.issues" :key="index" :class="['qaIssue', issue.level]">
                <span>{{ issue.message }}</span>
                <el-button v-if="issue.start !== undefined" size="small" text @click="seek(issue.start + (exportState.offset ?? 0))">定位</el-button>
              </p>
            </div>
            <p v-else>{{ exportState.qa.error }}</p>
          </el-popover>
        </template>
        <span v-else-if="exportState.state === 'error'" class="exportError" :title="exportState.error">导出失败：{{ exportState.error?.split("\n").pop() }}</span>
        <span v-else>已取消导出</span>
        <button v-if="exportState.state !== 'running'" class="headIcon" title="关闭" @click="exportState = null"><icon-x :size="13" /></button>
      </span>
      <template v-if="projectPath">
        <button class="headIcon" :class="{ on: assetsOpen }" title="显示 / 隐藏素材面板" @click="assetsOpen = !assetsOpen"><icon-layout-sidebar :size="17" /></button>
        <button class="headIcon" :class="{ on: sourceOpen }" title="显示 / 隐藏源监视器：在素材中点击文件观看、标记入出点，再插入或覆盖" @click="sourceOpen = !sourceOpen"><icon-device-tv :size="17" /></button>
        <button class="headIcon" :class="{ on: inspectorOpen && !transcriptOpen }" title="显示 / 隐藏属性面板" @click="toggleSide('inspector')"><icon-layout-sidebar-right :size="17" /></button>
        <button class="headIcon" :class="{ on: transcriptOpen }" title="文稿：逐词转写对白，删字即剪、清理口癖、生成字幕" @click="toggleSide('transcript')"><icon-file-text :size="17" /></button>
        <el-popover trigger="click" placement="bottom-end" :width="380" :showArrow="false" :destroyOnClose="true">
          <template #reference>
            <button class="headIcon" title="快照：保存当前时间线，随时恢复"><icon-history :size="17" /></button>
          </template>
          <snapshotsPanel :key="`${projectPath}#${snapshotsVersion}`" :media="media" :project="projectPath" :doc="doc" @restore="restoreSnapshot" />
        </el-popover>
        <button class="headIcon" title="快捷键（?）" @click="shortcutsVisible = true"><icon-keyboard :size="17" /></button>
        <button class="headIcon" :class="{ on: !!recording }" title="录制配音：从播放头开始边播边录（建议戴耳机），再次点击停止" @click="toggleRecording"><icon-microphone :size="17" /></button>
        <button class="headIcon" :disabled="!length" title="把播放头处的画面按导出效果存为 PNG" @click="exportFrame"><icon-camera :size="17" /></button>
        <el-button type="primary" size="small" :disabled="!length || exportState?.state === 'running'" title="MP4、GIF、MP3 或 WAV；整段或入点到出点；尺寸、画质与混入的轨道" @click="exportOptions = {}">
          <icon-share :size="14" />&nbsp;导出
        </el-button>
      </template>
    </div>

    <div v-if="projectPath && (lockHolder || takingOver || lockNote)" class="lockBanner" :class="{ locked: !!lockHolder }">
      <template v-if="lockHolder">
        <span class="lockDot" :style="{ background: lockHolder.color }" />
        <span><b>{{ lockHolder.name }}</b> {{ lockHolder.claim.kind === "agent" ? "的 Agent 正在修改" : "正在剪辑" }}这个工程。你现在只能查看、播放、导出和加批注标记，对方的改动会实时显示。</span>
        <el-button v-if="lockHolder.claim.kind !== 'agent'" size="small" type="primary" @click="takeOver">接手编辑</el-button>
      </template>
      <span v-else-if="takingOver">正在接手编辑，等对方最后的改动同步过来…</span>
      <template v-else>
        <span>{{ lockNote }}</span>
        <button class="headIcon" title="关闭" @click="lockNote = ''"><icon-x :size="13" /></button>
      </template>
    </div>

    <div v-if="!projectPath" class="videoEmpty">
      <icon-movie :size="40" stroke="1.3" />
      <b>{{ projects?.length ? translate("选择一个剪辑工程") : translate("工作区还没有剪辑工程") }}</b>
      <span>剪辑工程保存为工作区中的 JSON 文件，可以把画布生成的视频、图片与音频剪成成片。</span>
      <el-button type="primary" @click="newProject"><icon-plus :size="14" />&nbsp;新建剪辑</el-button>
    </div>

    <template v-else>
      <div class="videoUpper">
        <section v-if="assetsOpen" class="videoCard assetsCard" :style="{ width: `${assetsWidth}px` }">
          <assetsPanel :key="projectPath" :history="history" :directory="directory" :used="usedPaths" :refresh="refresh" :reveal="revealAsset" :projects="otherProjects" :pictureClips="selectedPictures.length" :magneticClips="selectedJoins.length"
            @open="openSource" @add="addToTimeline" @menu="assetMenu" @fromCanvas="canvasPickerVisible = true" @importFiles="importFiles" @addOnlineAudio="addOnlineAudio" @addDownloadedAudio="addDownloadedAudio"
            @addText="(text, style) => addItem({ text, style })" @addShape="kind => addItem({ text: '', style: shapeStyle, shape: newShape(kind, doc.width / doc.height) })"
            @addSticker="emoji => addItem({ text: emoji, style: { ...shapeStyle, size: 12, font: 'Segoe UI Emoji' } })" @addTemplate="addTemplate" @addEffect="addEffect"
            @look="name => history.set(patchClips(history.content.value, selectedPictures.map(clip => clip.id), lookPatch(name)))"
            @blend="blend => history.set(patchClips(history.content.value, selectedPictures.map(clip => clip.id), { blend: blend === 'normal' ? undefined : blend }))"
            @transition="applyTransition" @importSrt="importSrtText" @exportSrt="exportSrt" />
          <div class="paneHandle right" title="拖动调整宽度 · 双击恢复" @pointerdown="startResize($event, 'assets')" @dblclick="assetsWidth = 340" />
        </section>

        <section class="videoCard previewCard">
          <div ref="monitorsElement" class="monitors">
            <template v-if="sourceOpen">
              <div class="sourcePane" :style="{ flexBasis: `${sourceShare * 100}%` }" @pointerdown.capture="focus = 'source'">
                <sourceMonitor :source="source" :marks="marks" :fps="doc.fps" :active="focus === 'source'" :targets="sourceTargets" :target="sourceTargetId"
                  @marks="value => source && setMarks(source.path, value)" @activate="focus = 'source'" @target="value => (sourceTarget = value)" @put="mode => putSource(mode)"
                  @close="sourceOpen = false; focus = 'program'" @control="value => (sourceControl = value)" />
              </div>
              <div class="monitorSplit" title="拖动分配两个监视器的宽度 · 双击各占一半" @pointerdown="startResize($event, 'source')" @dblclick="sourceShare = 0.5" />
            </template>
            <div ref="programElement" class="programPane" :class="{ active: sourceOpen && focus === 'program' }" @pointerdown.capture="focus = 'program'">
              <videoPreview :history="history" :playing="playing" :rate="rate" :guides="guideMode" :zoom="zoom" :selection="selection"
                @select="ids => (selection = ids)" @time="onClockTime" @ended="onEnded" @scale="value => (shownScale = value)" @zoom="value => (zoom = value)" />
              <scrubBar :length="length" @seek="pointerSeek" />
              <div class="previewBar">
                <span class="timecode"><b><liveTime :format="value => smpte(value, doc.fps)" /></b><span class="total"> / {{ smpte(length, doc.fps) }}</span></span>
                <span v-if="rate !== 1 && playing" class="rateBadge">{{ rate > 0 ? "▶" : "◀" }} {{ Math.abs(rate) }}×</span>
                <el-select class="ratePick" :modelValue="playRate" size="small" title="播放速度" @change="value => { playRate = Number(value); if (playing && rate > 0) rate = playRate; }">
                  <el-option v-for="value in playRates" :key="value" :label="`${value}×`" :value="value" />
                </el-select>
                <span class="spacer" />
                <button class="barIcon" title="开头（Home）" @click="seek(0)"><icon-player-track-prev :size="15" /></button>
                <button class="barIcon" title="后退一帧（←）· Shift：一秒" @click="seek(now() - 1 / doc.fps)"><icon-player-skip-back :size="15" /></button>
                <button class="barIcon play" title="播放 / 暂停（空格）" :disabled="!length" @click="togglePlay"><component :is="playing ? IconPlayerPauseFilled : IconPlayerPlayFilled" :size="17" /></button>
                <button class="barIcon" title="前进一帧（→）· Shift：一秒" @click="seek(now() + 1 / doc.fps)"><icon-player-skip-forward :size="15" /></button>
                <button class="barIcon" title="结尾（End）" @click="seek(length)"><icon-player-track-next :size="15" /></button>
                <button class="barIcon" :class="{ on: loop }" :title="loop ? translate('循环播放已开启：在入点与出点（或整段）之间循环') : translate('循环播放')" @click="loop = !loop"><icon-repeat :size="15" /></button>
                <span class="spacer" />
                <button class="barIcon" title="缩小" @click="zoom = stepZoom(shownScale, -1)"><icon-zoom-out :size="15" /></button>
                <el-select class="zoomPick" :modelValue="zoom === null ? 'fit' : String(zoom)" size="small" @change="value => (zoom = value === 'fit' ? null : Number(value))">
                  <el-option :label="`${translate('适应')} (${Math.round(shownScale * 100)}%)`" value="fit" />
                  <el-option v-for="step in zoomSteps" :key="step" :label="`${Math.round(step * 100)}%`" :value="String(step)" />
                </el-select>
                <button class="barIcon" title="放大" @click="zoom = stepZoom(shownScale, 1)"><icon-zoom-in :size="15" /></button>
                <el-select class="guidePick" :modelValue="guideMode ?? ''" size="small" title="预览辅助线（不会导出）" @change="value => (guideMode = (value || null) as GuideMode | null)">
                  <el-option :label="translate('无辅助线')" value="" />
                  <el-option v-for="guide in guides" :key="guide.value" :label="translate(guide.label)" :value="guide.value" />
                </el-select>
                <button class="barIcon" title="全屏（F）· Esc 退出" @click="fullScreen"><icon-maximize :size="15" /></button>
              </div>
            </div>
          </div>
        </section>

        <section v-if="inspectorOpen || transcriptOpen" class="videoCard inspectorCard" :style="{ width: `${inspectorWidth}px` }">
          <div class="paneHandle left" title="拖动调整宽度 · 双击恢复" @pointerdown="startResize($event, 'inspector')" @dblclick="inspectorWidth = 320" />
          <transcriptPanel v-if="transcriptOpen" :key="projectPath" :history="history" :selection="selection" :time="time" :media="media" @seek="seek" />
          <videoInspector v-else :history="history" :selection="selection" :time="time" @seek="seek" @detachAudio="detach" @freeze="id => void freezeFrame(id)" />
        </section>
      </div>

      <div class="rowsHandle" title="拖动调整时间线高度 · 双击恢复" @pointerdown="startResize($event, 'timeline')" @dblclick="timelineHeight = 280" />
      <section class="videoCard timelineCard" :style="{ height: `${timelineHeight}px` }" @pointerdown.capture="focus = 'program'">
        <div class="timelineToolbar">
          <button class="barIcon" title="在播放头处切开（S）· Shift+S：所有轨道" @click="split()"><icon-scissors :size="16" /></button>
          <button class="barIcon" title="把选中片段与切开的另一段合并" :disabled="!canJoin(doc, selection)" @click="join()"><icon-arrow-merge :size="16" /></button>
          <button class="barIcon" title="切开并删除左侧（Q）" @click="splitSide('left')"><icon-arrow-bar-to-left :size="16" /></button>
          <button class="barIcon" title="切开并删除右侧（W）" @click="splitSide('right')"><icon-arrow-bar-to-right :size="16" /></button>
          <button class="barIcon" title="复制一份（Ctrl+D）" :disabled="!selection.length" @click="duplicateSelected()"><icon-copy :size="16" /></button>
          <button class="barIcon" title="在播放头处定格 2 秒" :disabled="!freezeTarget" @click="freezeTarget && freezeFrame(freezeTarget.id)"><icon-snowflake :size="16" /></button>
          <button class="barIcon" :title="ripple ? translate('删除并合拢空隙（波纹编辑已开启）') : translate('删除（Del）· Shift+Del 合拢空隙')" :disabled="!selection.length" @click="removeSelected()"><icon-trash :size="16" /></button>
          <span class="toolbarSeparator" />
          <button class="barIcon" :class="{ on: markerHere }" title="在播放头处添加 / 删除标记（M 添加）" @click="toggleMarker"><icon-bookmark :size="16" /></button>
          <button class="barIcon" title="静音 / 取消静音选中项" :disabled="!selection.length" @click="toggleFlag('muted')"><icon-volume-off :size="16" /></button>
          <button class="barIcon" title="隐藏 / 显示选中项（隐藏片段的声音照常播放）" :disabled="!selection.length" @click="toggleFlag('hidden')"><icon-eye-off :size="16" /></button>
          <button class="barIcon" title="在播放头处添加文字（T）" @click="addText()"><icon-typography :size="16" /></button>
          <span class="toolbarSeparator" />
          <button class="barIcon" title="标记入点（I）" @click="markProgram('in')">{</button>
          <button class="barIcon" title="标记出点（O）" @click="markProgram('out')">}</button>
          <template v-if="range.in !== null || range.out !== null">
            <el-button size="small" text title="移除入点到出点的内容，保留空隙（;）" @click="cutRange(false)">提升</el-button>
            <el-button size="small" text title="移除入点到出点的内容并合拢（'）" @click="cutRange(true)">提取</el-button>
            <button class="barIcon" title="清除入点与出点（Alt+X）" @click="setRange(noRange)"><icon-x :size="14" /></button>
          </template>
          <span class="toolbarSeparator" />
          <button class="barIcon" title="撤销（Ctrl+Z）" :disabled="!history.canUndo.value" @click="history.undo()"><icon-arrow-back-up :size="16" /></button>
          <button class="barIcon" title="重做（Ctrl+Shift+Z）" :disabled="!history.canRedo.value" @click="history.redo()"><icon-arrow-forward-up :size="16" /></button>
          <span class="spacer" />
          <span class="framePill">{{ doc.width }}×{{ doc.height }} · {{ doc.fps }} fps</span>
          <span class="spacer" />
          <button class="barIcon" :class="{ on: snapping }" :title="snapping ? translate('吸附已开启（N）') : translate('吸附已关闭（N）')" @click="snapping = !snapping"><icon-magnet :size="16" /></button>
          <button class="barIcon" :class="{ on: rippleOn }" :title="rippleOn ? translate('波纹编辑已开启：删除会合拢空隙') : translate('波纹编辑已关闭')" @click="rippleOn = !rippleOn"><icon-arrows-left-right :size="16" /></button>
          <span class="toolbarSeparator" />
          <button class="barIcon" title="缩小时间线" @click="pps = Math.max(minPps, pps / 1.4)"><icon-zoom-out :size="16" /></button>
          <el-slider class="ppsSlider" :modelValue="Math.log(pps)" :min="Math.log(minPps)" :max="Math.log(maxPps)" :step="0.01" :showTooltip="false" size="small" @input="value => (pps = Math.exp(value as number))" />
          <button class="barIcon" title="放大时间线" @click="pps = Math.min(maxPps, pps * 1.4)"><icon-zoom-in :size="16" /></button>
          <el-button size="small" text title="缩放到显示整个视频" @click="fitTimeline">适应</el-button>
        </div>
        <videoTimeline ref="timelineRef" :history="history" @openNested="openNested" :time="time" :pps="pps" :selection="selection" :snapping="snapping" :heights="heights" :range="range"
          @pps="value => (pps = value)" @select="ids => (selection = ids)" @seek="pointerSeek" @drop="onDrop" @sourceDrop="dropSource" @onlineDrop="(music, track, at) => addOnlineAudio(music.url, music.name, track, at)" @menu="timelineMenu" @addTrack="kind => history.set(addTrack(history.content.value, kind).doc)" @height="setHeight" />
      </section>
    </template>

    <contextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @close="menu = null" />
    <exportDialog v-if="exportOptions" :doc="doc" :only="exportOptions.only" :clipRange="exportOptions.part" :programRange="range.in !== null || range.out !== null ? rangeBounds() : undefined"
      @close="exportOptions = null" @export="options => { exportOptions = null; void runExport(options).catch(() => {}); }" />
    <canvasPicker v-if="canvasPickerVisible" @close="canvasPickerVisible = false" @pick="path => { canvasPickerVisible = false; void openSource(path); }"
      @addAll="paths => { canvasPickerVisible = false; void addFiles(paths, magneticTrack(history.content.value), null); }" />
    <el-dialog v-model="shortcutsVisible" title="快捷键" width="min(560px, calc(100vw - 32px))" appendToBody>
      <table class="shortcutTable">
        <tr v-for="([keys, action], index) in shortcuts" :key="index"><td><kbd>{{ typeof keys === "string" ? keys : translate(keys) }}</kbd></td><td>{{ translate(action) }}</td></tr>
      </table>
    </el-dialog>
    <el-dialog :modelValue="!!watching" :title="watching ? fileName(watching.path) : ''" width="min(900px, calc(100vw - 32px))" appendToBody destroyOnClose @close="watching = null">
      <img v-if="watching && extOf(watching.path) === 'gif'" class="watchMedia" :src="watching.url" alt="" />
      <audio v-else-if="watching && mediaKind(watching.path) === 'audio'" class="watchMedia" :src="watching.url" controls autoplay />
      <video v-else-if="watching" class="watchMedia" :src="watching.url" controls autoplay />
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, provide, ref, shallowRef, watch } from "vue";
import axios from "axios";
import { ElMessage, ElMessageBox } from "element-plus";
import { msg, t, translate } from "@toonflow/i18n/vue";
import { currentShare, encodeDoc, videoLockKey, type EditClaim } from "@/lib/share/session";
import { diff, patchDoc } from "@/lib/share/entries";
import { capcutMusicEnabled } from "@toonflow/server/capcutMusic";
import { IconPlayerPauseFilled, IconPlayerPlayFilled } from "@tabler/icons-vue";
import { useWorkspaceStore } from "@/stores/workspace";
import type { VideoClip, VideoDirection, VideoDoc, VideoEffectKind, VideoExportOptions, VideoShape, VideoTextStyle, VideoTrack, VideoTransitionKind } from "./types";
import type { TextSnapshot } from "@/lib/workspaceFiles";
import { useHistory } from "./useHistory";
import { linkClips, syncLinks, unlinkClips } from "./links";
import { safePlatforms, type SafePlatform } from "./safeZone";
import { createMedia, videoFolders } from "./media";
import { isNested, isNestedPath, nestedPaths } from "./nested";
import { createVideoProject, listVideoProjects, makeSnapshot, readSnapshots, readVideoProject, saveVideoProject, serializeVideo, writeSnapshots, type VideoProjectEntry, type VideoSnapshot } from "./videoFile";
import { guides, type GuideMode } from "./guides";
import { captionPresets, lookPatch } from "./presets";
import { markAt, putRange, rangeClip, type SourceMarks } from "./sourceEdit";
import { stepZoom, zoomSteps } from "./viewZoom";
import { analyzeClip, analyzeOps, applyOps, clipHighlights, describeDoc, probeOps, sampleCache } from "./agentOps";
import { docToFcpxml } from "./fcpxml";
import { sceneTimes } from "./scenes";
import { describeWords, findWords, wordTimes } from "./transcript";
import { autoColorPatch, colorStats, describeColor } from "./colorMatch";
import { sameValue } from "./merge";
import { captionKaraoke, captionPreset, whisperLanguage } from "./whisper";
import { describeQa, type QaReport } from "./exportQa";
import { newTemplate, setTemplateLoader, templateSeconds } from "./phoneUi";
import {
  addEffectTrack, addTrack, asPhoto, canJoin, frameClip, placeTemplate, clipLength, closeGaps, copyItems, detachAudio, docLength, duplicate, effectSeconds, effectTrackFor, extOf, fileName, fits, fonts, formatSrt,
  freeTrackAt, gapAt, insertIndex, itemsAcross, joinItems, magneticTrack, mediaKind, mergeDocs, newDoc, newEffect, newShape, normalizeDoc, parseSrt, pasteItems, patchClips,
  patchTexts, patchTracks, placeAll, placeClip, remove, removeRange, shapeStyle, smpte, snapPoints, splitItems, subtitleStyle, syncDelete, textSeconds, trim, uid, type Clipboard,
  directions, transitionDirected, transitionKinds, withTransition,
} from "./timeline";
import { directionLabels, transitionLabels } from "./labels";
import assetsPanel from "./components/assetsPanel.vue";
import videoPreview from "./components/videoPreview.vue";
import videoTimeline, { type MenuTarget, type ProgramRange } from "./components/videoTimeline.vue";
import videoInspector from "./components/videoInspector.vue";
import transcriptPanel from "./components/transcriptPanel.vue";
import sourceMonitor, { type SourceControl, type SourceFile } from "./components/sourceMonitor.vue";
import scrubBar from "./components/scrubBar.vue";
import liveTime from "./components/liveTime.vue";
import contextMenu, { type MenuItem } from "./components/contextMenu.vue";
import exportDialog from "./components/exportDialog.vue";
import canvasPicker from "./components/canvasPicker.vue";
import snapshotsPanel from "./components/snapshotsPanel.vue";

type SaveState = "saved" | "unsaved" | "saving" | "error";
/** `qa`：MP4 导出后的自动质检，进行中为 "running"，失败为错误文字；`offset` 为导出范围起点（成片秒换算回时间线）。 */
type ExportState = { state: "running" | "done" | "error" | "cancelled"; progress: number; output: string; error?: string; controller?: AbortController; qa?: QaReport | "running" | { error: string }; offset?: number };

const workspaceStore = useWorkspaceStore();
const directory = workspaceStore.project?.directory ?? "";
const media = createMedia(directory);
setTemplateLoader(path => media.url(path));
provide("videoMedia", media);
const clock = shallowRef(0);
provide("videoClock", clock);
const storage = (key: string) => `toonflow:video:${key}`;
const stored = <T,>(key: string, fallback: T): T => {
  try { return JSON.parse(localStorage.getItem(storage(key)) ?? "null") ?? fallback; } catch { return fallback; }
};
const persisted = <T,>(key: string, fallback: T) => {
  const value = ref(stored(key, fallback));
  watch(value, next => localStorage.setItem(storage(key), JSON.stringify(next)), { deep: true });
  return value;
};

const panelElement = ref<HTMLElement>();
const monitorsElement = ref<HTMLElement>();
const programElement = ref<HTMLElement>();
const timelineRef = ref<InstanceType<typeof videoTimeline>>();
const active = ref(true);
const ready = ref(false);
const projects = shallowRef<VideoProjectEntry[] | null>(null);
const projectPath = ref("");
const projectListVisible = ref(false);
const loadingProject = ref(false);
const history = useHistory<VideoDoc>(newDoc(), syncLinks, (before, after) => allowEdit(before, after));
const doc = computed(() => history.content.value);
const places = computed(() => placeAll(doc.value));
const length = computed(() => docLength(doc.value, places.value));
const projectName = computed(() => projectPath.value.split("/").pop()!.replace(/\.json$/i, ""));
/** 可以嵌进当前工程的其他剪辑工程（素材面板与菜单列出；是否成环在添加时检查）。 */
const otherProjects = computed(() => new Set((projects.value ?? []).map(item => item.path).filter(path => path !== projectPath.value)));
watch(projectPath, path => media.setProject(path), { immediate: true });
// 嵌套片段：增减时立即、之后每 5 秒检查一次被嵌套工程（本机或共享项目里别人改了它），内容变了就重新渲染缓存。
watch(() => nestedPaths(doc.value).join("\n"), () => media.refreshNested(history.content.value));
const nestedTimer = setInterval(() => { if (active.value && !playing.value) media.refreshNested(history.content.value); }, 5000);
onBeforeUnmount(() => clearInterval(nestedTimer));

// 播放头：`clock` 播放时每帧更新（只有预览、播放头和时间码读取），`time` 每 250 毫秒及停止时跟随，供属性面板与时间线使用。
const time = ref(0);
const playing = ref(false);
const rate = ref(1);
/** 播放速度（空格播放时使用；J / L 倍速仍按 1 倍起）。 */
const playRate = persisted("playRate", 1);
const playRates = [0.25, 0.5, 1, 1.5, 2, 4];
/** 每个工程上次的播放头位置，重新打开时回到这里。 */
const playheads = persisted<Record<string, number>>("playheads", {});
watch(time, value => {
  if (!projectPath.value || playing.value) return;
  playheads.value = { ...playheads.value, [projectPath.value]: Math.round(value * 1000) / 1000 };
});

/** 声卡输出延迟（秒）：播放中按 M 打标记时减去，标记落在听到的位置。只测量一次，Windows 常报 0。 */
let measuredLatency: number | null = null;
function audioLatency() {
  if (measuredLatency !== null) return measuredLatency;
  try {
    const context = new AudioContext();
    measuredLatency = Math.min(0.3, Math.max(0, (context.baseLatency ?? 0) + (context.outputLatency ?? 0)));
    void context.close();
  } catch {
    measuredLatency = 0;
  }
  return measuredLatency;
}

/** 在时间线上点击或拖动定位是编辑动作：先暂停，选中的画面保持不动。 */
function pointerSeek(value: number) {
  playing.value = false;
  seek(value);
}
const now = () => clock.value;
let lastCommit = 0;
const selection = ref<string[]>([]);
const saveState = ref<SaveState>("saved");
const busy = ref("");
const note = ref<{ text: string; path?: string } | null>(null);
const menu = shallowRef<{ x: number; y: number; items: MenuItem[] } | null>(null);
const exportOptions = shallowRef<{ only?: VideoTrack; part?: { start: number; end: number } } | null>(null);
const exportState = ref<ExportState | null>(null);
const canvasPickerVisible = ref(false);
const shortcutsVisible = ref(false);
const watching = ref<{ path: string; url: string } | null>(null);
const refresh = ref(0);
const revealAsset = ref<{ path: string; key: number } | null>(null);
const resizing = ref(false);
const recording = shallowRef<{ stop: () => void; since: number } | null>(null);
const recordingNow = ref(Date.now());
let clipboard: Clipboard | null = null;

const pps = persisted("pps", 40);
const minPps = 4;
const maxPps = 400;
const timelineHeight = persisted("timelineHeight", 280);
const assetsWidth = persisted("assetsWidth", 340);
const inspectorWidth = persisted("inspectorWidth", 320);
const sourceShare = persisted("sourceShare", 0.5);
const assetsOpen = persisted("assetsOpen", true);
const inspectorOpen = persisted("inspectorOpen", true);
const transcriptOpen = persisted("transcriptOpen", false);
/** 属性面板与文稿共用右侧位置：点亮的那个再点一次就收起。 */
function toggleSide(which: "inspector" | "transcript") {
  const shown = (inspectorOpen.value || transcriptOpen.value) && transcriptOpen.value === (which === "transcript");
  inspectorOpen.value = !shown;
  transcriptOpen.value = !shown && which === "transcript";
}
const sourceOpen = persisted("sourceOpen", false);
const snapping = persisted("snapping", true);
const rippleOn = persisted("ripple", false);
const loop = persisted("loop", false);
const guideMode = persisted<GuideMode | null>("guide", null);
const heights = persisted<Record<string, number>>("trackHeights", {});
const ranges = persisted<Record<string, ProgramRange>>("ranges", {});
const marksMap = persisted<Record<string, SourceMarks>>("sourceMarks", {});
const zoom = ref<number | null>(null);
const shownScale = ref(1);
const ripple = computed(() => rippleOn.value);
const saveLabel = computed(() => ({ saved: translate("已保存"), saving: translate("保存中…"), unsaved: translate("已编辑"), error: translate("未保存") })[saveState.value]);
const recordingClock = computed(() => {
  const seconds = Math.max(0, Math.floor((recordingNow.value - (recording.value?.since ?? recordingNow.value)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
});

function report(error: unknown) {
  const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || error.message : error instanceof Error ? error.message : String(error);
  ElMessage.error(message);
}

// ---- 工程列表与打开 ----

async function loadProjects() {
  try {
    projects.value = await listVideoProjects(media.files);
  } catch (error) {
    projects.value = [];
    report(error);
  }
}

async function newProject() {
  const session = projectSession;
  const ticket = opening;
  try {
    await flushSave();
    if (!currentSession(session) || ticket !== opening) return;
    const path = await createVideoProject(media.files, translate("剪辑"));
    await loadProjects();
    if (!currentSession(session) || ticket !== opening) return;
    await openProject(path);
  } catch (error) {
    report(error);
  }
}

let snapshot: Pick<TextSnapshot, "revision" | "encoding"> | null = null;
let lastSaved = "";
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | null = null;
let opening = 0;
let projectSession = 0;
let disposed = false;
const currentSession = (session: number) => !disposed && session === projectSession && workspaceStore.project?.directory === directory;

async function openProject(path: string) {
  projectListVisible.value = false;
  if (path === projectPath.value) {
    ++opening;
    loadingProject.value = false;
    return;
  }
  const ticket = ++opening;
  try {
    await flushSave();
    if (ticket !== opening || disposed) return;
    loadingProject.value = true;
    const loaded = await readVideoProject(media.files, path);
    if (ticket !== opening || disposed) return;
    // 读取目标工程期间仍可编辑旧工程，切换前必须再次排空保存。
    await flushSave();
    if (ticket !== opening || disposed) return;
    pauseAll();
    busy.value = "";
    note.value = null;
    watching.value = null;
    source.value = null;
    sourceControl.value = null;
    menu.value = null;
    exportOptions.value = null;
    canvasPickerVisible.value = false;
    cancelSave();
    snapshot = loaded.snapshot;
    lastSaved = serializeVideo(loaded.doc);
    projectPath.value = path;
    localStorage.setItem(storage(`last:${directory}`), path);
    history.reset(loaded.doc);
    playing.value = false;
    seek(playheads.value[path] ?? 0);
    selection.value = [];
    saveState.value = "saved";
    void backfillSizes(loaded.doc);
  } catch (error) {
    report(error);
  } finally {
    if (ticket === opening) loadingProject.value = false;
  }
}

/** 旧片段缺少像素尺寸时补读，使画框与蒙版比例正确。 */
async function backfillSizes(value: VideoDoc) {
  const session = projectSession;
  const missing = value.clips.filter(clip => clip.kind !== "audio" && clip.kind !== "effect" && !clip.width);
  if (!missing.length) return;
  const sizes = new Map<string, { width: number; height: number }>();
  await Promise.all([...new Set(missing.map(clip => clip.src))].map(async src => {
    const info = await media.probe(src).catch(() => null);
    if (info?.width && info.height) sizes.set(src, { width: info.width, height: info.height });
  }));
  if (currentSession(session) && sizes.size && !lockHolder.value) history.live(patchClips(history.content.value, missing.map(clip => clip.id), clip => sizes.get(clip.src) ?? {}));
}

async function renameProject(path: string) {
  let name: string;
  try {
    ({ value: name } = await ElMessageBox.prompt(translate("名称"), translate("重命名剪辑工程"), { inputValue: path.split("/").pop()!.replace(/\.json$/i, ""), inputValidator: value => (!!value.trim() && !/[\\/:*?"<>|]/.test(value)) || translate("名称不能为空或包含特殊字符") }));
  } catch {
    return;
  }
  try {
    await renameProjectTo(path, name);
  } catch (error) {
    report(error);
  }
}

/** 重命名工程文件；当前打开的工程先保存并跟随新路径。返回新路径。 */
async function renameProjectTo(path: string, name: string) {
  if (!name.trim() || /[\\/:*?"<>|]/.test(name)) throw new Error(translate("名称不能为空或包含特殊字符"));
  const target = `${path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : ""}${name.trim()}.json`;
  if (target === path) return path;
  if (path === projectPath.value) await flushSave();
  while (saving) await saving;
  saving = media.files.rename(path, target).then(() => {
    if (path === projectPath.value) {
      projectPath.value = target;
      localStorage.setItem(storage(`last:${directory}`), target);
    }
  }).finally(() => { saving = null; });
  await saving;
  await flushSave();
  await loadProjects();
  return target;
}

async function deleteProject(path: string) {
  try {
    await ElMessageBox.confirm(t`将删除工程文件“${path}”。时间线引用的素材与已导出的文件不会被删除，此操作无法撤销。`, translate("删除剪辑工程？"), { type: "warning", confirmButtonText: translate("删除") });
  } catch {
    return;
  }
  try {
    ++opening;
    while (saving) await saving;
    if (path === projectPath.value) {
      pauseAll();
      cancelSave();
      projectPath.value = "";
      snapshot = null;
      history.reset(newDoc());
      source.value = null;
      menu.value = null;
      exportOptions.value = null;
      canvasPickerVisible.value = false;
    }
    await media.files.remove(path);
    await loadProjects();
  } catch (error) {
    report(error);
  }
}

// ---- 保存：防抖覆盖写入；文件被外部修改时与本页未保存的修改三方合并后再写 ----

watch(() => history.content.value, () => {
  if (disposed || !projectPath.value) return;
  if (serializeVideo(history.content.value) === lastSaved) return;
  saveState.value = saving ? "saving" : "unsaved";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSave().catch(() => {}), 600);
});

async function writeNow(path: string, session: number) {
  const value = history.content.value;
  const text = serializeVideo(value);
  if (text === lastSaved || !snapshot) return;
  const baseline = lastSaved;
  const expected = snapshot;
  const isCurrent = () => session === projectSession && path === projectPath.value;
  saveState.value = "saving";
  try {
    const revision = await saveVideoProject(media.files, path, value, expected);
    if (!isCurrent()) return;
    snapshot = { ...expected, revision };
    lastSaved = text;
  } catch (error) {
    if (!axios.isAxiosError(error) || error.response?.status !== 409 || !isCurrent()) throw error;
    // 文件在别处被修改：以上次保存的内容为基准合并，再保存合并结果。
    const latest = await readVideoProject(media.files, path);
    if (!isCurrent()) return;
    const base = baseline ? normalizeDoc(JSON.parse(baseline)) : newDoc();
    const merged = mergeDocs(base, history.content.value, latest.doc);
    snapshot = latest.snapshot;
    lastSaved = serializeVideo(latest.doc);
    history.live(merged);
    const revision = await saveVideoProject(media.files, path, merged, latest.snapshot);
    if (!isCurrent()) return;
    snapshot = { ...latest.snapshot, revision };
    lastSaved = serializeVideo(merged);
  }
}

async function flushSave() {
  clearTimeout(saveTimer);
  const path = projectPath.value;
  const session = projectSession;
  if (!path) return;
  while (session === projectSession && path === projectPath.value) {
    if (saving) {
      await saving;
      continue;
    }
    clearTimeout(saveTimer);
    if (serializeVideo(history.content.value) === lastSaved || !snapshot) {
      saveState.value = "saved";
      return;
    }
    saving = writeNow(path, session).catch(error => {
      if (session === projectSession && path === projectPath.value) saveState.value = "error";
      report(error);
      throw error;
    }).finally(() => { saving = null; });
    await saving;
    // 写入期间发生的修改（包括冲突合并后的编辑）也必须保存后才能返回。
  }
}

function cancelSave() {
  projectSession++;
  clearTimeout(saveTimer);
  lastSaved = serializeVideo(history.content.value);
}

// ---- 共享项目：时间线按条目（片段、文字、轨道…）实时同步；见 docs/sharedProjects.md ----

let shareTimer: ReturnType<typeof setTimeout> | undefined;
let applyingShared = false;
/** 共享会话认定的内容（自己最后发出的或最后收到的）；别人的改动按它算出差异，再并进本地内容和撤销历史。 */
let sharedDoc: VideoDoc | null = null;
/** 拖动、裁剪中收到的远端改动，松手后再应用。 */
let heldRemote: Record<string, unknown> | null = null;

function scheduleShare() {
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    const share = currentShare.value;
    // 暂缓着远端改动时不发：本地内容还没有那些改动，发出去会把它们改回去。松手应用后再发。
    if (!share || !projectPath.value || heldRemote) return;
    if (share.local(projectPath.value, "video", history.content.value as unknown as Record<string, unknown>)) sharedDoc = history.content.value;
  }, 120);
}
watch(() => history.content.value, () => {
  if (!applyingShared && currentShare.value && projectPath.value) scheduleShare();
});

/** 别人的改动只按条目差异并进当前内容与整段历史：本地还没发出的修改保留，撤销也不会退掉别人的改动。 */
function applyRemote(value: Record<string, unknown>) {
  const incoming = normalizeDoc(value);
  const ops = sharedDoc ? diff(encodeDoc("video", sharedDoc as unknown as Record<string, unknown>), encodeDoc("video", incoming as unknown as Record<string, unknown>)) : null;
  sharedDoc = incoming;
  applyingShared = true;
  try {
    if (!ops) history.replace(incoming);
    else if (ops.length) history.rebase(current => patchDoc(current, ops));
  } finally { applyingShared = false; }
}

watch(history.settled, () => {
  if (!heldRemote) return;
  const value = heldRemote;
  heldRemote = null;
  applyRemote(value);
  scheduleShare();
});

watch([currentShare, projectPath], ([share, path], _previous, onCleanup) => {
  sharedDoc = null;
  heldRemote = null;
  dropLock();
  lockNote.value = "";
  if (!share || !path) return;
  const unbind = share.bind(path, "video", {
    apply: value => {
      if (sharedDoc && history.editing()) heldRemote = value;
      else applyRemote(value);
    },
    filesArrived: () => {
      refresh.value++;
      applyingShared = true;
      try { history.replace({ ...history.content.value }); } finally { applyingShared = false; }
    },
    removed: () => ElMessage.warning(t`剪辑工程“${path}”已被其他成员删除`),
    snapshot: () => {
      sharedDoc = history.content.value;
      return history.content.value as unknown as Record<string, unknown>;
    },
  });
  onCleanup(unbind);
});

// ---- 共享项目：工程级编辑锁。一条时间线同一时间只让一个人改，别人只读并实时看到改动；批注标记不受锁限制。 ----

/** 正在剪这个工程、并且优先于自己的人；没有时为 null。 */
const lockHolder = computed(() => {
  const share = currentShare.value;
  return share?.online && projectPath.value ? share.editorOf(videoLockKey(projectPath.value)) : null;
});
const takingOver = ref(false);
const lockNote = ref("");
let releaseLock: (() => void) | undefined;
let agentEditing = false;
let warnedAt = 0;

const lockMessage = (holder: { name: string; claim: EditClaim }) =>
  `${holder.name} ${holder.claim.kind === "agent" ? "的 Agent 正在修改剪辑工程" : "正在剪辑工程"} ${projectPath.value}，等对方完成后再修改`;
/** 只改了批注标记（其余字段按值相同）。 */
const markersOnly = (before: VideoDoc, after: VideoDoc) =>
  (Object.keys({ ...before, ...after }) as (keyof VideoDoc)[]).every(key => key === "markers" || before[key] === after[key] || sameValue(before[key], after[key]));

function dropLock() {
  releaseLock?.();
  releaseLock = undefined;
}

/** 第一次修改时宣告；5 分钟没有改动由会话自动放开。 */
function claimLock(takeover = false) {
  const share = currentShare.value;
  if (!share || !projectPath.value) return;
  lockNote.value = "";
  releaseLock ??= share.claimEdit(videoLockKey(projectPath.value), { label: projectName.value, takeover, onExpire: () => {
    releaseLock = undefined;
    lockNote.value = "5 分钟没有改动，已放开这个工程的编辑；再改时会重新占用";
  } });
}

/** 每次修改前经过这里：别人持锁时拒绝（Agent 调用直接报错），否则宣告自己在剪。 */
function allowEdit(before: VideoDoc, after: VideoDoc) {
  if (!currentShare.value?.online || !projectPath.value || markersOnly(before, after)) return true;
  const holder = lockHolder.value;
  if (holder || takingOver.value) {
    const message = holder ? lockMessage(holder) : "正在接手编辑，稍等片刻";
    if (agentEditing) throw new Error(message);
    if (Date.now() - warnedAt > 3000) {
      warnedAt = Date.now();
      ElMessage.warning(message);
    }
    return false;
  }
  claimLock();
  return true;
}

// 别人接手（或几乎同时开始而更早）：自己转为只读。
watch(lockHolder, holder => {
  if (holder) lockNote.value = "";
  if (!holder || !releaseLock) return;
  dropLock();
  ElMessage.warning(`${holder.name} 接手了剪辑工程，已转为只读`);
});

/** 接手：排到对方前面，对方随即只读；等 1.5 秒让对方最后的改动推上来（实时并入），之后才允许修改。 */
async function takeOver() {
  const holder = lockHolder.value;
  if (!holder || takingOver.value) return;
  if (holder.claim.kind === "agent") return void ElMessage.warning(lockMessage(holder));
  takingOver.value = true;
  try {
    claimLock(true);
    await new Promise(resolve => setTimeout(resolve, 1500));
  } finally {
    takingOver.value = false;
  }
}

onBeforeUnmount(dropLock);

// 在线状态：正在剪的工程与选中的片段。
watch(() => [projectPath.value, selection.value.join(",")] as const, ([path, selected]) => {
  if (path) currentShare.value?.setPresence({ doc: path, panel: "video", selection: selected ? selected.split(",") : [] });
});

// ---- 播放头 ----

function seek(value: number) {
  const next = Math.max(0, Math.min(value, Math.max(length.value, 0)));
  clock.value = next;
  time.value = next;
}

watch(playing, value => { if (!value) time.value = clock.value; });

const range = computed(() => ranges.value[projectPath.value] ?? noRange);
const noRange: ProgramRange = { in: null, out: null };
function setRange(next: ProgramRange) {
  const { [projectPath.value]: _old, ...rest } = ranges.value;
  ranges.value = next.in === null && next.out === null ? rest : { ...rest, [projectPath.value]: next };
}
function markProgram(which: "in" | "out", at = now()) {
  const next = { ...range.value, [which]: at };
  if (next.in !== null && next.out !== null && next.out <= next.in) next[which === "in" ? "out" : "in"] = null;
  setRange(next);
}
const rangeBounds = () => ({ start: range.value.in ?? 0, end: range.value.out ?? length.value });

/** 预览每帧回报的时间；循环播放越过出点（或结尾）时回到入点（或开头）。 */
function onClockTime(value: number) {
  let looped = false;
  if (loop.value && rate.value > 0) {
    const { start, end } = rangeBounds();
    if (end - start > 0.05 && value >= end - 0.5 / doc.value.fps) [value, looped] = [start, true];
  }
  clock.value = value;
  const current = performance.now();
  if (current - lastCommit < 250 && !looped) return;
  lastCommit = current;
  time.value = value;
}

function onEnded() {
  playing.value = false;
  rate.value = 1;
  if (loop.value) {
    seek(rangeBounds().start);
    requestAnimationFrame(() => { playing.value = true; });
  }
}

function togglePlay() {
  if (!length.value) return;
  rate.value = playRate.value;
  if (!playing.value && now() >= (loop.value ? range.value.out ?? length.value : length.value) - 1e-3) seek(loop.value ? range.value.in ?? 0 : 0);
  playing.value = !playing.value;
}

/** J / L：倒放 / 正放，同方向再按一次速度加倍（最高 8 倍）；K 停止。 */
function shuttle(direction: 1 | -1) {
  if (!length.value) return;
  const same = playing.value && Math.sign(rate.value) === direction;
  rate.value = same ? direction * Math.min(8, Math.abs(rate.value) * 2) : direction;
  if (!playing.value && direction > 0 && now() >= length.value - 1e-3) seek(0);
  playing.value = true;
}

/** ↑ / ↓：上一个 / 下一个编辑点（片段或文字边缘、标记）。 */
function jump(direction: 1 | -1) {
  const points = [...new Set(snapPoints(doc.value, places.value, -1, new Set()).filter(point => point >= 0).map(point => Math.round(point * 1000) / 1000))].sort((a, b) => a - b);
  const at = now();
  const next = direction > 0 ? points.find(point => point > at + 1e-3) : [...points].reverse().find(point => point < at - 1e-3);
  if (next !== undefined) seek(next);
}

// ---- 编辑 ----

const firstTrack = (kind: VideoTrack["kind"]) => (kind === "video" ? magneticTrack(history.content.value) : history.content.value.tracks.find(track => track.kind === kind)!);
const usedPaths = computed(() => new Set(doc.value.clips.map(clip => clip.src)));

/** 把文件放到轨道 `t` 处：磁性轨插入最近的间隙（或末尾），其他轨从 `t` 起依次排列；类型不符时放到第一条合适的轨道。 */
async function addFiles(paths: string[], track: VideoTrack, at: number | null) {
  const session = projectSession;
  const startAt = at ?? now();
  const usable = paths.filter(path => mediaKind(path) || isNestedPath(path));
  if (!usable.length) return ElMessage.warning(translate("只有视频、图片、音频和剪辑工程能放到时间线上"));
  busy.value = t`正在读取 ${usable.length} 个文件…`;
  const settled = await Promise.allSettled(usable.map(path => media.clipFor(path, track.id)));
  if (!currentSession(session)) return;
  busy.value = "";
  track = history.content.value.tracks.find(item => item.id === track.id) ?? track;
  if (!history.content.value.tracks.includes(track)) return;
  const clips = settled.flatMap(result => (result.status === "fulfilled" && result.value ? [result.value] : []));
  const failed = settled.find(result => result.status === "rejected") as PromiseRejectedResult | undefined;
  if (failed) report(failed.reason);
  if (!clips.length) return;
  const made: string[] = [];
  history.set(value => {
    let next = value;
    let index = track.magnetic && at !== null ? insertIndex(value, at) : undefined;
    let start = startAt;
    for (const clip of clips) {
      const target = clip.kind === "audio" ? (track.kind === "audio" ? track : value.tracks.find(item => item.kind === "audio")!) : track.kind === "video" ? track : magneticTrack(value);
      const placed = { ...clip, track: target.id };
      next = { ...next, clips: [...next.clips, placed] };
      if (target.magnetic) {
        next = placeClip(next, placed.id, target.id, { index: index ?? Infinity });
        if (index !== undefined) index++;
      } else {
        next = placeClip(next, placed.id, target.id, { start });
        start += clipLength(placed);
      }
      made.push(placed.id);
    }
    return next;
  });
  selection.value = made;
}

const onDrop = (paths: string[], track: VideoTrack, at: number) => void addFiles(paths, track, at);

/** 打开嵌套片段引用的剪辑工程；工程已不在时提示。 */
async function openNested(path: string) {
  const found = await media.files.readText(path, 64).then(() => true, () => false);
  if (!found) return ElMessage.warning(`${translate("找不到剪辑工程")} ${path}`);
  await openProject(path);
}

/** 直接放到时间线：视频与图片追加到 V1 末尾，声音放在播放头处。 */
function addToTimeline(path: string) {
  const kind = isNestedPath(path) ? "video" : mediaKind(path);
  if (!kind) return;
  void (kind === "audio" ? addFiles([path], firstTrack("audio"), now()) : addFiles([path], magneticTrack(history.content.value), null));
}

async function importFiles(files: File[]) {
  const session = projectSession;
  try {
    busy.value = t`正在导入 ${files.length} 个文件…`;
    const paths: string[] = [];
    for (const file of files) {
      if (!currentSession(session)) return;
      paths.push(await media.importFile(file));
    }
    if (!currentSession(session)) return;
    busy.value = "";
    refresh.value++;
    for (const path of paths) addToTimeline(path);
  } catch (error) {
    if (currentSession(session)) {
      busy.value = "";
      report(error);
    }
  }
}

/** 下载在线曲库的歌曲并导入；拖到轨道时放在落点，点 + 时放在播放头。 */
async function addOnlineAudio(url: string, name: string, track?: VideoTrack, at?: number) {
  if (!capcutMusicEnabled) return;
  const session = projectSession;
  try {
    busy.value = translate("正在下载音乐…");
    const resp = await fetch(`/api/music/download?url=${encodeURIComponent(url)}`);
    if (!resp.ok) throw new Error(translate("下载失败"));
    const blob = await resp.blob();
    if (!currentSession(session)) return;
    const file = new File([blob], name, { type: blob.type || "audio/mpeg" });
    const path = await media.importFile(file);
    if (!currentSession(session)) return;
    busy.value = "";
    refresh.value++;
    if (track) void addFiles([path], track, at ?? null);
    else addToTimeline(path);
  } catch (error) {
    if (currentSession(session)) {
      busy.value = "";
      report(error);
    }
  }
}

/** YouTube 音频库里的一首：放进素材的 imports/youtube（项目里已有就用那份），`place` 时添加到播放头，否则在素材里定位它。 */
async function addDownloadedAudio(video: { id: string; title: string }, place: boolean) {
  const session = projectSession;
  try {
    const { path, existed } = await media.importYoutube(video.id, video.title, async () => {
      const response = await fetch(`/api/youtube/file?id=${encodeURIComponent(video.id)}`, { headers: { "x-toonflow-workspace": "1" } });
      if (!response.ok) throw new Error(translate("下载失败"));
      return response.blob();
    });
    if (!currentSession(session)) return;
    refresh.value++;
    if (place) addToTimeline(path);
    else revealAsset.value = { path, key: Date.now() };
    ElMessage.success(existed ? t`项目素材里已有这首：${path}` : t`已保存到素材：${path}`);
  } catch (error) {
    if (currentSession(session)) report(error);
  }
}

function importSrtText(text: string, name: string, trackId: string) {
  const cues = parseSrt(text);
  if (!cues.length) return ElMessage.warning(t`${name} 中没有找到字幕`);
  const style = history.content.value.texts.find(item => item.track === trackId && !item.shape)?.style ?? subtitleStyle;
  history.set(value => ({ ...value, texts: [...value.texts.filter(item => item.track !== trackId), ...cues.map(cue => ({ id: uid(), track: trackId, text: cue.text, start: cue.start, duration: cue.end - cue.start, style }))] }));
}

/** 右键菜单的声音分析与镜头检测操作：与 Agent 的 editVideo 共用实现，整批算一次撤销。 */
async function audioOps(ops: Parameters<typeof applyOps>[1], message: string) {
  const session = projectSession;
  const base = history.content.value;
  busy.value = message;
  try {
    const analysis = await analyzeOps(base, ops, media);
    if (!currentSession(session)) return;
    if (history.content.value !== base) return ElMessage.warning(translate("分析期间工程已修改，请重试"));
    const result = applyOps(base, ops, new Map(), analysis);
    if (result.doc !== base) history.set(result.doc);
    ElMessage.success(result.notes.join("；") || translate("完成"));
  } catch (error) {
    report(error);
  } finally {
    if (currentSession(session)) busy.value = "";
  }
}

/** 人声分离：分离期间在顶部显示进度，完成后把人声 / 伴奏放到音轨上。 */
async function separateClip(id: string, keep: "voice" | "music" | "both") {
  const clip = history.content.value.clips.find(item => item.id === id);
  if (!clip) return;
  const session = projectSession;
  busy.value = translate("正在分离人声…");
  try {
    await media.stemsOf(clip.src, undefined, (progress, label) => { if (currentSession(session)) busy.value = `${label} ${Math.round(progress)}%`; });
  } catch (error) {
    if (currentSession(session)) busy.value = "";
    return report(error);
  }
  if (currentSession(session)) busy.value = "";
  await audioOps([{ op: "separateVoice", id, keep }], translate("正在分离人声…"));
}

function exportSrt(track: VideoTrack) {
  const texts = doc.value.texts.filter(item => item.track === track.id);
  if (!texts.length) return ElMessage.warning(t`${track.name} 上没有文字`);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([formatSrt(texts)], { type: "text/plain;charset=utf-8" }));
  link.download = `${projectName.value} - ${track.name}.srt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function addText(at = now(), trackId?: string) {
  const track = trackId ?? firstTrack("text").id;
  const style = doc.value.texts.filter(item => item.track === track && !item.shape).pop()?.style ?? subtitleStyle;
  const id = uid();
  history.set(value => ({ ...value, texts: [...value.texts, { id, track, text: "", start: at, duration: textSeconds, style }] }));
  selection.value = [id];
}

/** 在播放头处的第一条文字轨添加文字项（文字、图形或贴纸）。 */
function addItem(item: { text: string; style: VideoTextStyle; shape?: VideoShape }) {
  const id = uid();
  const track = firstTrack("text").id;
  const start = now();
  history.set(value => ({ ...value, texts: [...value.texts, { id, track, start, duration: textSeconds, ...item }] }));
  selection.value = [id];
}

/** 在播放头处添加手机界面模板。 */
function addTemplate(name: string) {
  const template = newTemplate(name);
  const placed = placeTemplate(history.content.value, template, now(), templateSeconds[template.kind]);
  history.set(placed.doc);
  selection.value = [placed.id];
}

function framePhone(id: string) {
  try {
    const result = frameClip(history.content.value, id);
    history.set(result.doc);
    if (result.frame) selection.value = [result.frame];
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  }
}

/** 在播放头处添加特效，放到有空位的最上层视频轨（没有时新建特效轨）。 */
function addEffect(kind: VideoEffectKind) {
  const value = history.content.value;
  const at = now();
  let next = value;
  let track = effectTrackFor(value, at, at + effectSeconds[kind]);
  if (!track) ({ doc: next, track } = addEffectTrack(value));
  const effect = newEffect(kind, track.id, at);
  history.set({ ...next, clips: [...next.clips, effect] });
  selection.value = [effect.id];
}

const addMarker = (at = now()) => history.set(value => ({ ...value, markers: [...value.markers, { id: uid(), time: at, label: "", ...(currentShare.value && { author: currentShare.value.name }) }] }));
const markerHere = computed(() => doc.value.markers.some(marker => Math.abs(marker.time - time.value) < 0.5 / doc.value.fps));
function toggleMarker() {
  const near = doc.value.markers.find(marker => Math.abs(marker.time - now()) < 0.5 / doc.value.fps);
  if (near) history.set(value => remove(value, [near.id]));
  else addMarker();
}

function split(ids = selection.value) {
  const value = history.content.value;
  const at = now();
  const targets = ids.length ? ids : value.clips.filter(clip => {
    const place = places.value.get(clip.id)!;
    return clip.track === magneticTrack(value).id && at > place.start && at < place.end;
  }).map(clip => clip.id);
  const result = splitItems(value, targets, at);
  if (result.doc !== value) history.set(result.doc);
}

/** Shift+S / Ctrl+K：切开所有未锁定轨道上播放头经过的内容。 */
function splitAll() {
  const value = history.content.value;
  const result = splitItems(value, itemsAcross(value, now()), now());
  if (result.doc !== value) history.set(result.doc);
}

/** 删除选中项：V1 片段会带走其下其他轨道的内容并一起前移（见 syncDelete）。 */
function removeSelected(ids = selection.value) {
  if (!ids.length) return;
  history.set(value => syncDelete(value, ids, ripple.value));
  selection.value = [];
}

function rippleSelected(ids = selection.value) {
  if (!ids.length) return;
  history.set(value => syncDelete(value, ids, true));
  selection.value = [];
}

/** 切开并删除左 / 右侧：选中且被播放头经过的项（否则所有被经过的项）去掉播放头之前 / 之后的部分。 */
function splitSide(side: "left" | "right") {
  let value = history.content.value;
  const at = now();
  const across = itemsAcross(value, at);
  const chosen = selection.value.filter(id => across.includes(id));
  const targets = chosen.length ? chosen : across;
  if (!targets.length) return;
  let next = at;
  for (const id of targets) {
    const placeMap = placeAll(value);
    const text = value.texts.find(item => item.id === id);
    const start = text ? text.start : placeMap.get(id)!.start;
    const end = text ? text.start + text.duration : placeMap.get(id)!.end;
    value = trim(value, id, side === "left" ? "start" : "end", side === "left" ? at - start : at - end);
    // V1 片段裁掉开头后会合拢，原本在播放头的画面移到了片段起点。
    if (side === "left" && !text && value.tracks.find(track => track.id === value.clips.find(clip => clip.id === id)?.track)?.magnetic) next = Math.min(next, start);
  }
  history.set(value);
  seek(next);
}

/** Q / W：把播放头下的片段（优先选中的，否则 V1 的）的开头 / 结尾裁到播放头。 */
function trimToPlayhead(edge: "start" | "end") {
  const value = history.content.value;
  const at = now();
  const inside = (id: string) => at > places.value.get(id)!.start + 1e-3 && at < places.value.get(id)!.end - 1e-3;
  const magneticId = magneticTrack(value).id;
  const clip = value.clips.find(item => selection.value.includes(item.id) && inside(item.id)) ?? value.clips.find(item => item.track === magneticId && inside(item.id));
  if (!clip) return;
  const place = places.value.get(clip.id)!;
  history.set(trim(value, clip.id, edge, edge === "start" ? at - place.start : at - place.end));
  if (edge === "start" && clip.track === magneticId) seek(place.start);
}

/** 静音 / 隐藏选中项：有任一未开启则全部开启，否则全部关闭。 */
function toggleFlag(flag: "muted" | "hidden", ids = selection.value) {
  const value = history.content.value;
  const clips = value.clips.filter(clip => ids.includes(clip.id) && (flag === "hidden" ? clip.kind !== "audio" : clip.kind !== "image" && clip.kind !== "effect"));
  const texts = flag === "hidden" ? value.texts.filter(text => ids.includes(text.id)) : [];
  if (!clips.length && !texts.length) return;
  const on = [...clips, ...texts].some(item => !item[flag as "hidden"]);
  let next = patchClips(value, clips.map(clip => clip.id), { [flag]: on || undefined });
  if (texts.length) next = patchTexts(next, texts.map(text => text.id), () => ({ hidden: on || undefined }));
  history.set(next);
}

function join(ids = selection.value) {
  const value = history.content.value;
  const next = joinItems(value, ids);
  if (next === value) return ElMessage.warning(translate("没有可合并的内容：请选择被切开的片段，或切开后的几段（同一文件、相邻、中间未删除内容）"));
  history.set(next);
  selection.value = ids.filter(id => next.clips.some(clip => clip.id === id));
}

const copy = (ids = selection.value) => { clipboard = copyItems(doc.value, ids); };
function paste() {
  if (!clipboard) return;
  const result = pasteItems(history.content.value, clipboard, now());
  history.set(result.doc);
  selection.value = result.made;
}
function duplicateSelected(ids = selection.value) {
  if (!ids.length) return;
  const result = duplicate(history.content.value, ids);
  history.set(result.doc);
  selection.value = result.made;
}

function detach(id: string) {
  const result = detachAudio(history.content.value, id);
  if (!result.made) return;
  history.set(result.doc);
  selection.value = [result.made];
}

function photo(id: string) {
  const result = asPhoto(history.content.value, id);
  if (!result.made.length) return;
  history.set(result.doc);
  selection.value = [id];
}

const selectedPictures = computed(() => doc.value.clips.filter(clip => selection.value.includes(clip.id) && clip.kind !== "audio" && clip.kind !== "effect" && doc.value.tracks.find(track => track.id === clip.track)?.kind === "video"));
const selectedJoins = computed(() => {
  const magneticId = magneticTrack(doc.value).id;
  const first = doc.value.clips.find(clip => clip.track === magneticId)?.id;
  return selectedPictures.value.filter(clip => clip.track === magneticId && clip.id !== first);
});
const applyTransition = (kind: VideoTransitionKind | "cut", duration: number, direction?: VideoDirection) =>
  history.set(patchClips(history.content.value, selectedJoins.value.map(clip => clip.id), { transition: kind === "cut" ? undefined : { kind, duration, ...(direction && { direction }) } }));

const freezeTarget = computed(() => {
  const inside = (clip: VideoClip) => clip.kind === "video" && time.value > places.value.get(clip.id)!.start + 1e-3 && time.value < places.value.get(clip.id)!.end - 1e-3;
  return doc.value.clips.find(clip => selection.value.includes(clip.id) && inside(clip)) ?? doc.value.clips.find(clip => clip.track === magneticTrack(doc.value).id && inside(clip));
});

/** 定格：把播放头处的画面存为原尺寸图片，在片段两段之间保持 2 秒，并沿用片段的外观（填充、位置、裁切、调色…）。 */
async function freezeFrame(id: string) {
  const session = projectSession;
  const value = history.content.value;
  const clip = value.clips.find(item => item.id === id);
  const place = places.value.get(id);
  const at = now();
  if (!clip || !place || clip.kind !== "video" || at <= place.start || at >= place.end) return;
  try {
    busy.value = translate("正在生成静帧…");
    const path = await media.still(clip.src, clip.in + (at - place.start) * (clip.speed ?? 1), clip.name);
    if (!currentSession(session) || history.content.value !== value) return;
    const { id: _id, kind: _kind, src: _src, name: _name, in: _in, out: _out, srcDuration: _srcDuration, speed: _speed, volume: _volume, muted: _muted, audioFadeIn: _audioFadeIn, audioFadeOut: _audioFadeOut, transition: _transition, keys: _keys, fadeIn: _fadeIn, fadeOut: _fadeOut, kenBurns: _kenBurns, moveTo: _moveTo, start: _start, ...look } = clip;
    const still: VideoClip = { ...look, id: uid(), kind: "image", src: path, name: t`${clip.name}（定格）`, in: 0, out: 2 };
    history.set(current => {
      const result = splitItems(current, [id], at);
      const second = result.made[id];
      let next = { ...result.doc, clips: [...result.doc.clips, still] };
      const track = next.tracks.find(item => item.id === clip.track)!;
      if (track.magnetic) {
        const onTrack = next.clips.filter(item => item.track === track.id && item.id !== still.id);
        return placeClip(next, still.id, track.id, { index: onTrack.findIndex(item => item.id === second) });
      }
      next = placeClip(next, still.id, track.id, { start: at });
      return second ? patchClips(next, [second], item => ({ start: (item.start ?? at) + 2 })) : next;
    });
    selection.value = [still.id];
    refresh.value++;
  } catch (error) {
    report(error);
  } finally {
    if (currentSession(session)) busy.value = "";
  }
}

/** 播放头处的画面按导出效果保存为 PNG。 */
async function exportFrame() {
  const session = projectSession;
  try {
    busy.value = translate("正在渲染画面…");
    const path = await media.renderFrame(history.content.value, now(), projectName.value);
    if (!currentSession(session)) return;
    note.value = { text: t`已保存画面：${fileName(path)}`, path };
    refresh.value++;
  } catch (error) {
    report(error);
  } finally {
    if (currentSession(session)) busy.value = "";
  }
}

/** 导出当前工程；成功返回输出路径，失败或取消时更新导出状态后抛出（界面调用忽略异常）。 */
async function runExport(options: VideoExportOptions, signal?: AbortSignal) {
  void flushSave().catch(() => {});
  const controller = new AbortController();
  const exportSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  exportState.value = { state: "running", progress: 0, output: "", controller };
  try {
    let installed: string[] | undefined;
    const output = options.format === "fcpxml"
      ? await media.writeNew(videoFolders.exports, `${projectName.value}.fcpxml`, docToFcpxml(await media.flatten(history.content.value, exportSignal), directory, projectName.value))
      : options.format === "jianying"
      ? await media.exportJianying(history.content.value, projectName.value).then(result => { installed = result.installed; return result.folder; })
      : await media.runExport(history.content.value, options, projectName.value, progress => { if (exportState.value) exportState.value.progress = progress; }, exportSignal);
    exportState.value = { state: "done", progress: 1, output, offset: options.range?.start ?? 0 };
    refresh.value++;
    const broken = nestedPaths(history.content.value).filter(path => media.nestedNotes.has(path));
    if (broken.length) ElMessage.warning(`${translate("这些嵌套工程不能用，导出时留空")}：${broken.map(path => `${fileName(path)}（${media.nestedNotes.get(path)}）`).join("、")}`);
    if (options.format === undefined || options.format === "mp4") void checkExport(output, options);
    if (installed) {
      if (installed.length) ElMessage.success(`${translate("已放入剪映草稿目录，重新打开剪映即可在草稿列表看到")}：${installed.map(fileName).join("、")}`);
      else ElMessage.warning(translate("没有找到剪映或 CapCut 的草稿目录：请把 exports 里的草稿文件夹复制到剪映「草稿位置」里"));
    }
    return output;
  } catch (error) {
    exportState.value = exportSignal.aborted
      ? { state: "cancelled", progress: 0, output: "" }
      : { state: "error", progress: 0, output: "", error: error instanceof Error ? error.message : String(error) };
    throw error;
  }
}

/** 导出质检：图片片段处的静止画面不算冻帧。结果写回导出状态，Agent 导出时一并返回。 */
let qaJob: Promise<QaReport> | null = null;
function checkExport(output: string, options: VideoExportOptions) {
  const doc = history.content.value;
  const offset = options.range?.start ?? 0;
  const places = placeAll(doc);
  const stills = doc.clips.filter(clip => clip.kind === "image").map(clip => ({ start: places.get(clip.id)!.start - offset, end: places.get(clip.id)!.end - offset }));
  const state = exportState.value!;
  state.qa = "running";
  const job = media.checkFile(output, stills);
  qaJob = job;
  job.then(report => { if (exportState.value?.output === output) exportState.value.qa = report; })
    .catch(error => { if (exportState.value?.output === output) exportState.value.qa = { error: error instanceof Error ? error.message : String(error) }; });
  return job;
}

// ---- Agent ----

// 每次内容变化（含撤销、用户编辑、切换工程）都换新的 revision，Agent 基于旧内容的修改会被拒绝。
let docRevision = 0;
watch(() => history.content.value, () => docRevision++, { flush: "sync" });
const revisionOf = () => `${projectPath.value}#${docRevision}`;

function agentState() {
  return {
    projects: (projects.value ?? []).slice(0, 100),
    project: projectPath.value ? { path: projectPath.value, name: projectName.value } : null,
    revision: revisionOf(),
    // 共享项目里别人正在剪这个工程时，Agent 先告诉用户，不要开始生成素材。
    lockedBy: lockHolder.value ? { name: lockHolder.value.name, by: lockHolder.value.claim.kind === "agent" ? "agent" : "person" } : null,
    ...(projectPath.value ? describeDoc(history.content.value) : {}),
    playhead: Math.round(time.value * 1000) / 1000,
    selection: selection.value,
    ...(exportState.value && { lastExport: { state: exportState.value.state, output: exportState.value.output, ...(exportState.value.error && { error: exportState.value.error }) } }),
  };
}

/** 共享项目里改时间线的调用：别人持锁时直接报错不排队；改动期间在线状态显示「X 的 Agent 正在修改」。 */
async function agentCall(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const share = currentShare.value;
  const changes = name === "editVideo" || name === "undoVideo" || (name === "videoVersions" && args.action === "restore");
  if (!changes || !share?.online || !projectPath.value) return runAgentCall(name, args, signal);
  if (lockHolder.value) throw new Error(lockMessage(lockHolder.value));
  // 15 分钟没有任何改动就放开，防止 Agent 卡住时一直占着。
  const release = share.claimEdit(videoLockKey(projectPath.value), { label: "Agent", kind: "agent", idle: 15 * 60 * 1000 });
  agentEditing = true;
  try {
    return await runAgentCall(name, args, signal);
  } finally {
    agentEditing = false;
    release();
  }
}

async function runAgentCall(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  signal.throwIfAborted();
  if (name === "getVideoEditor") {
    if (!projects.value) await loadProjects();
    return agentState();
  }
  if (name === "openVideoProject") {
    const session = projectSession;
    await flushSave();
    const sizes: Record<string, [number, number]> = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350], "3:4": [1080, 1440] };
    const size = typeof args.aspect === "string" ? sizes[args.aspect] : undefined;
    const path = typeof args.create === "string"
      ? await createVideoProject(media.files, args.create, size ? { ...newDoc(), width: size[0], height: size[1] } : undefined)
      : String(args.path);
    if (!currentSession(session)) throw new Error("工作区已切换，本次调用已停止");
    await loadProjects();
    if (!projects.value?.some(item => item.path === path)) throw new Error(`没有剪辑工程 ${path}`);
    await openProject(path);
    signal.throwIfAborted();
    if (projectPath.value !== path) throw new Error("剪辑工程打开失败");
    return agentState();
  }
  if (name === "probeVideoMedia") {
    const results = [];
    for (const path of args.paths as string[]) {
      signal.throwIfAborted();
      results.push(await media.probe(path).then(info => ({ path, kind: mediaKind(path), ...info }), error => ({ path, error: error instanceof Error ? error.message : String(error) })));
    }
    return { media: results };
  }
  if (name === "listVideoFonts") return { fonts, note: "setTextStyle font 也可以填本机已安装的其他字体名" };
  if (name === "manageVideoProjects") {
    if (args.action === "rename") {
      const path = String(args.path);
      if (!(await listVideoProjects(media.files)).some(item => item.path === path)) throw new Error(`没有剪辑工程 ${path}`);
      await renameProjectTo(path, String(args.name));
    } else if (args.action === "duplicate") {
      const path = String(args.path);
      if (path === projectPath.value) await flushSave();
      const { doc: copy } = await readVideoProject(media.files, path);
      await createVideoProject(media.files, typeof args.name === "string" ? args.name : `${fileName(path).replace(/\.json$/i, "")} 副本`, copy);
    }
    await loadProjects();
    return { projects: projects.value ?? [], current: projectPath.value || null };
  }
  if (name === "viewVideoFrames" && typeof args.path === "string") {
    return { images: await media.peekFrames(history.content.value, args.times as number[], Number(args.width ?? 480), args.path, signal) };
  }
  if (!projectPath.value) throw new Error("还没有打开剪辑工程，先用 openVideoProject 打开或新建");
  if (name === "viewVideoFrames") {
    const total = length.value;
    if (!total) throw new Error("时间线是空的");
    const times = (args.times as number[]).map(time => Math.min(time, Math.max(0, total - 0.01)));
    return { length: Math.round(total * 1000) / 1000, images: await media.peekFrames(history.content.value, times, Number(args.width ?? 480), undefined, signal) };
  }
  if (name === "watchVideo") {
    const total = length.value;
    if (!total) throw new Error("时间线是空的");
    const start = Math.min(Number(args.start), Math.max(0, total - 0.1));
    const end = Math.min(Number(args.end), total);
    if (end - start < 0.1) throw new Error(`时间线总长 ${Math.round(total * 1000) / 1000} 秒，start 要早于 end`);
    // 帧数上限 48，超出时降低每秒帧数。
    const fps = Math.min(Number(args.fps ?? 2), 48 / (end - start));
    const { images, audio } = await media.watchRange(history.content.value, start, end, fps, Number(args.width ?? 384), signal);
    return { length: Math.round(total * 1000) / 1000, start, end, fps: Math.round(fps * 100) / 100, images, audio: audio && { data: audio, mimeType: "audio/mpeg" } };
  }
  if (name === "findVideoHighlights") {
    const options = { count: args.count as number, length: args.length as number, query: args.query as string | undefined };
    if (typeof args.path === "string") {
      const clip = await media.clipFor(args.path, "");
      if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) throw new Error(`${args.path} 不是视频或音频文件`);
      return { path: args.path, duration: clip.out, highlights: await clipHighlights(clip, media, options, signal), note: "时间为源文件秒；放上时间线后可用 trim 取其中一段，或 editVideo highlightReel" };
    }
    const results = [];
    for (const id of args.ids as string[]) {
      signal.throwIfAborted();
      const doc = history.content.value;
      const clip = doc.clips.find(item => item.id === id);
      if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) throw new Error(`${id} 不是时间线上的视频或音频片段`);
      const place = placeAll(doc).get(id)!;
      const speed = clip.speed ?? 1;
      const toTimeline = (t: number) => Math.round((place.start + (t - clip.in) / speed) * 1000) / 1000;
      const picks = await clipHighlights(clip, media, options, signal);
      results.push({ id, name: clip.name, highlights: picks.map(pick => ({ ...pick, timelineStart: toTimeline(pick.start), timelineEnd: toTimeline(pick.end) })) });
    }
    return { clips: results, note: "start/end 为源文件秒，timelineStart/timelineEnd 为当前时间线秒；按得分从高到低" };
  }
  if (name === "inspectVideoColor") {
    const results = [];
    for (const id of args.ids as string[]) {
      signal.throwIfAborted();
      const clip = history.content.value.clips.find(item => item.id === id);
      if (!clip || (clip.kind !== "video" && clip.kind !== "image")) throw new Error(`${id} 不是时间线上的视频或图片片段`);
      const stats = colorStats(await media.colorFramesOf(clip.src, clip.in, clip.out, signal));
      results.push({ id, name: clip.name, ...stats, verdict: describeColor(stats), suggested: autoColorPatch(stats), current: { brightness: clip.brightness ?? 1, contrast: clip.contrast ?? 1, saturation: clip.saturation ?? 1 } });
    }
    return { clips: results, note: "统计的是素材原始画面（未含片段调色）；suggested 为 autoColor 会设置的值" };
  }
  if (name === "videoVersions") {
    const project = projectPath.value;
    const list = await readSnapshots(media.files, project);
    const describe = (items: VideoSnapshot[]) => items.map(({ id, name: label, createdAt, clips, length: seconds }) => ({ id, name: label, createdAt: new Date(createdAt).toISOString(), clips, length: Math.round(seconds * 1000) / 1000 }));
    if (args.action === "save") {
      const label = typeof args.name === "string" && args.name ? args.name : new Date().toLocaleString();
      const next = [makeSnapshot(label, history.content.value), ...list];
      await writeSnapshots(media.files, project, next, media.ensureDirectory);
      snapshotsVersion.value++;
      return { snapshots: describe(next) };
    }
    if (args.action === "restore") {
      const item = list.find(snapshot => snapshot.id === args.id);
      if (!item) throw new Error(`没有快照 ${String(args.id)}`);
      const current = history.content.value;
      const next = list.some(snapshot => sameValue(snapshot.doc, current)) ? list : [makeSnapshot(t`恢复“${item.name}”之前`, current), ...list];
      if (next !== list) await writeSnapshots(media.files, project, next, media.ensureDirectory);
      if (projectPath.value !== project || history.content.value !== current) throw new Error("剪辑工程在此期间已被修改，请重试");
      restoreSnapshot(item.doc, item.name);
      snapshotsVersion.value++;
      return { ...agentState(), restored: item.name };
    }
    return { snapshots: describe(list) };
  }
  if (name === "editVideo") {
    if (args.revision !== revisionOf()) throw new Error("剪辑工程在此期间已被修改，请重新 getVideoEditor 后基于最新内容重做");
    const ops = args.ops as Parameters<typeof applyOps>[1];
    const base = history.content.value;
    const path = projectPath.value;
    const probed = await probeOps(ops, media.clipFor);
    const analysis = await analyzeOps(base, ops, media, signal);
    signal.throwIfAborted();
    if (projectPath.value !== path || history.content.value !== base) throw new Error("剪辑工程在读取素材期间已被修改，请重新 getVideoEditor 后再试");
    const result = applyOps(base, ops, probed, analysis);
    if (result.doc !== base) history.set(result.doc);
    if (result.made.length) selection.value = result.made.filter(id => result.doc.clips.some(clip => clip.id === id) || result.doc.texts.some(text => text.id === id));
    return { ...agentState(), made: result.made, ...(result.notes.length && { notes: result.notes }) };
  }
  if (name === "analyzeVideoAudio") {
    const samples = sampleCache(media.samplesOf);
    const results = [];
    for (const id of args.ids as string[]) {
      signal.throwIfAborted();
      const clip = history.content.value.clips.find(item => item.id === id);
      if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) throw new Error(`${id} 不是时间线上的视频或音频片段`);
      results.push(await analyzeClip(clip, await samples(clip.src), args as { thresholdDb?: number; minSilence?: number; pad?: number }));
    }
    return { clips: results };
  }
  if (name === "transcribeVideo") {
    if (typeof args.language === "string") whisperLanguage.value = args.language;
    const results = [];
    for (const id of args.ids as string[]) {
      signal.throwIfAborted();
      const clip = history.content.value.clips.find(item => item.id === id);
      if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) throw new Error(`${id} 不是时间线上的视频或音频片段`);
      const words = await media.transcriptOf(clip.src, signal);
      const times = wordTimes(history.content.value, id, words);
      if (typeof args.query === "string") results.push({ id, name: clip.name, src: clip.src, total: words.length, found: findWords(words, times, args.query) });
      else results.push({ id, name: clip.name, src: clip.src, total: words.length, visible: times.filter(time => time !== null).length, words: describeWords(words, times) });
    }
    return { clips: results, format: "每行：词序号 源文件秒 词；cutWords 用词序号" };
  }
  if (name === "detectVideoScenes") {
    const results = [];
    for (const id of args.ids as string[]) {
      signal.throwIfAborted();
      const clip = history.content.value.clips.find(item => item.id === id);
      if (!clip || clip.kind !== "video") throw new Error(`${id} 不是时间线上的视频片段`);
      const scenes = await media.scenesOf(clip.src, args as { threshold?: number; minScene?: number }, signal);
      results.push({ id, name: clip.name, scenes, timeline: sceneTimes(history.content.value, id, scenes).map(time => Math.round(time * 1000) / 1000) });
    }
    return { clips: results };
  }
  if (name === "undoVideo") {
    const redo = args.redo === true;
    let done = 0;
    for (; done < Number(args.steps ?? 1); done++) {
      if (redo ? !history.canRedo.value : !history.canUndo.value) break;
      if (redo) history.redo();
      else history.undo();
    }
    return { ...agentState(), [redo ? "redone" : "undone"]: done };
  }
  if (name === "exportVideo") {
    if (!length.value) throw new Error("时间线是空的，没有可导出的内容");
    if (exportState.value?.state === "running") throw new Error("正在导出，等这次导出完成后再试");
    const output = await runExport(args as VideoExportOptions, signal);
    const qa = (args.format ?? "mp4") === "mp4" && qaJob ? await qaJob.then(describeQa, error => `质检失败：${error instanceof Error ? error.message : String(error)}`) : undefined;
    return { output, format: args.format ?? "mp4", length: Math.round(length.value * 1000) / 1000, ...(qa && { qa }) };
  }
  throw new Error(`未知剪辑操作 ${name}`);
}

async function playOutput(path: string) {
  const session = projectSession;
  try {
    const url = await media.url(path);
    if (currentSession(session)) watching.value = { path, url };
  } catch (error) {
    report(error);
  }
}

const reveal = (path: string) => void media.files.reveal(path).catch(report);

/** 录制配音：从播放头开始边播边录（建议戴耳机），停止后放到当时空闲的音频轨。 */
let recordingTimer: ReturnType<typeof setInterval> | undefined;
let requestingRecording = false;
async function toggleRecording() {
  if (recording.value) return recording.value.stop();
  if (requestingRecording) return;
  const session = projectSession;
  requestingRecording = true;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    return report(new Error(t`无法使用麦克风：${(error as Error).message}`));
  } finally {
    requestingRecording = false;
  }
  if (!currentSession(session) || !active.value) {
    stream.getTracks().forEach(track => track.stop());
    return;
  }
  const type = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find(item => MediaRecorder.isTypeSupported(item));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks: Blob[] = [];
  const start = now();
  const path = projectPath.value;
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  recorder.onstop = async () => {
    stream.getTracks().forEach(track => track.stop());
    recording.value = null;
    clearInterval(recordingTimer);
    if (!currentSession(session)) return;
    playing.value = false;
    const blob = new Blob(chunks, { type: recorder.mimeType });
    if (!blob.size || path !== projectPath.value) return;
    try {
      busy.value = translate("正在保存配音…");
      const output = await media.convertRecording(blob, recorder.mimeType.includes("ogg") ? "ogg" : "webm");
      if (!currentSession(session)) return;
      const clip = await media.clipFor(output, "");
      if (!clip || !currentSession(session)) return;
      history.set(value => {
        const end = start + clipLength(clip);
        let next = value;
        let track = freeTrackAt(value, "audio", start, end);
        if (!track) ({ doc: next, track } = addTrack(value, "audio"));
        next = { ...next, clips: [...next.clips, { ...clip, track: track.id, name: translate("配音") }] };
        return placeClip(next, clip.id, track.id, { start });
      });
      selection.value = [clip.id];
      refresh.value++;
    } catch (error) {
      report(error);
    } finally {
      if (currentSession(session)) busy.value = "";
    }
  };
  recorder.start(1000);
  recording.value = { stop: () => recorder.state !== "inactive" && recorder.stop(), since: Date.now() };
  recordingTimer = setInterval(() => { recordingNow.value = Date.now(); }, 500);
  rate.value = 1;
  if (length.value && now() < length.value - 1e-3) playing.value = true;
}

/** 提升（保留空隙）或提取（合拢）入点到出点之间的内容。 */
function cutRange(rippleRange: boolean) {
  if (range.value.in === null && range.value.out === null) return ElMessage.warning(translate("请先在时间线上标记入点（I）和 / 或出点（O）"));
  const { start, end } = rangeBounds();
  history.set(value => removeRange(value, start, end, rippleRange));
  selection.value = [];
  seek(start);
  if (rippleRange) setRange(noRange);
}

function deleteTrack(track: VideoTrack) {
  const session = projectSession;
  const used = doc.value.clips.filter(clip => clip.track === track.id).length + doc.value.texts.filter(text => text.track === track.id).length;
  const drop = () => {
    if (currentSession(session)) history.set(value => ({ ...value, tracks: value.tracks.filter(item => item.id !== track.id), clips: value.clips.filter(clip => clip.track !== track.id), texts: value.texts.filter(text => text.track !== track.id) }));
  };
  if (!used) return drop();
  void ElMessageBox.confirm(t`轨道上的 ${used} 项内容会一起删除（Ctrl+Z 可恢复）。`, t`删除 ${track.name}？`, { type: "warning", confirmButtonText: translate("删除") }).then(drop, () => {});
}

function setHeight(trackId: string, height: number | null) {
  const { [trackId]: _old, ...rest } = heights.value;
  heights.value = height === null ? rest : { ...rest, [trackId]: height };
}

function fitTimeline() {
  const width = timelineRef.value?.fit() ?? 800;
  pps.value = Math.min(maxPps, Math.max(minPps, (width - 180) / Math.max(length.value, 5)));
}

function fullScreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void programElement.value?.requestFullscreen().catch(() => {});
}

const snapshotsVersion = ref(0);
function restoreSnapshot(value: VideoDoc, name: string) {
  history.set(value);
  selection.value = [];
  busy.value = t`已恢复“${name}”· Ctrl+Z 撤销`;
  setTimeout(() => { if (busy.value.includes(name)) busy.value = ""; }, 4000);
}

// ---- 源监视器 ----

const source = shallowRef<SourceFile | null>(null);
const sourceControl = shallowRef<SourceControl | null>(null);
const sourceTarget = ref<string | null>(null);
const focus = ref<"source" | "program">("program");
const marks = computed(() => (source.value && marksMap.value[source.value.path]) || { in: null, out: null });
function setMarks(path: string, value: SourceMarks) {
  const { [path]: _old, ...rest } = marksMap.value;
  marksMap.value = value.in === null && value.out === null ? rest : { ...Object.fromEntries(Object.entries(rest).slice(-199)), [path]: value };
}
const sourceTargets = computed(() => (source.value ? doc.value.tracks.filter(track => fits(source.value!.clip, track) && !track.locked) : []));
// 已选轨道仍适用时用它，否则画面放 V1、声音放第一条音频轨。
const sourceTargetId = computed(() => sourceTargets.value.find(track => track.id === sourceTarget.value)?.id ?? sourceTargets.value.find(track => track.magnetic)?.id ?? sourceTargets.value.find(track => track.kind === "audio")?.id ?? sourceTargets.value[0]?.id ?? null);

/** 在源监视器打开文件（`marks`：例如时间线片段的入出点）。 */
let sourceRequest = 0;
async function openSource(path: string, value?: SourceMarks) {
  const session = projectSession;
  const request = ++sourceRequest;
  if (isNestedPath(path)) return void ElMessage.info(translate("剪辑工程拖到轨道或点 + 添加为嵌套片段；右键可以打开它"));
  if (!mediaKind(path)) return;
  try {
    busy.value = t`正在读取 ${fileName(path)}…`;
    const clip = await media.clipFor(path, "");
    if (!clip || !currentSession(session) || request !== sourceRequest) return;
    if (value) setMarks(path, value);
    source.value = { path, clip };
    sourceOpen.value = true;
    focus.value = "source";
  } catch (error) {
    report(error);
  } finally {
    if (currentSession(session)) busy.value = "";
  }
}

/** 在轨道 `at` 处插入或覆盖标记区间；播放头移到其末尾。 */
function putSource(mode: "insert" | "overwrite", at = now(), trackId = sourceTargetId.value) {
  if (!source.value) return;
  if (!trackId) return ElMessage.warning(t`没有可放置 ${source.value.clip.name} 的未锁定轨道`);
  const clip = { ...rangeClip(source.value.clip, marks.value), id: uid() };
  history.set(value => putRange(value, clip, trackId, at, mode));
  selection.value = [clip.id];
  seek(at + clipLength(clip));
}

/** 手柄拖到轨道：V1 上插入最近的间隙，其他轨覆盖原有内容。 */
function dropSource(track: VideoTrack, at: number) {
  if (!source.value) return;
  if (!fits(source.value.clip, track)) return ElMessage.warning(t`${source.value.clip.name} 不能放到 ${track.name}`);
  if (!track.magnetic) return putSource("overwrite", at, track.id);
  const onTrack = doc.value.clips.filter(clip => clip.track === track.id);
  const index = insertIndex(doc.value, at);
  putSource("insert", index ? places.value.get(onTrack[index - 1]!.id)!.end : 0, track.id);
}

// ---- 菜单 ----

/** 选中项里的视频与音频片段（可联动的）。 */
const linkable = (ids: string[]) => ids.filter(id => doc.value.clips.some(item => item.id === id && item.kind !== "effect"));

function timelineMenu(event: MouseEvent, target: MenuTarget, at: number) {
  const session = projectSession;
  const items: MenuItem[] = [];
  if (target.marker) {
    const marker = doc.value.markers.find(item => item.id === target.marker)!;
    items.push(
      { label: translate("重命名标记…"), onClick: () => void ElMessageBox.prompt(translate("标签"), translate("标记"), { inputValue: marker.label }).then(({ value }) => { if (currentSession(session)) history.set(current => ({ ...current, markers: current.markers.map(item => (item.id === marker.id ? { ...item, label: value } : item)) })); }, () => {}) },
      {
        label: translate("批注意见…"),
        hint: marker.note ? `${marker.author ? `${marker.author}：` : ""}${marker.note}` : undefined,
        onClick: () => void ElMessageBox.prompt(translate("写给剪辑的人的意见（留空删除）"), translate("批注"), { inputType: "textarea", inputValue: marker.note ?? "" }).then(({ value }) => {
          if (currentSession(session)) history.set(current => ({ ...current, markers: current.markers.map(item => (item.id === marker.id ? { ...item, note: value.trim() || undefined, author: currentShare.value?.name ?? item.author } : item)) }));
        }, () => {}),
      },
      { label: translate("删除标记"), danger: true, onClick: () => history.set(current => remove(current, [marker.id])) },
    );
  } else if (target.transition) {
    // 转场标记：转场存在后一片段上；时长为设置值，相邻片段不够长时实际会缩短。
    const clip = doc.value.clips.find(item => item.id === target.transition);
    if (!clip?.transition) return;
    const current = clip.transition;
    const locked = !!target.track?.locked;
    const set = (patch: Partial<VideoClip>) => history.set(patchClips(history.content.value, [clip.id], patch));
    items.push(
      { label: translate(transitionLabels[current.kind]), disabled: true },
      "sep",
      { label: translate("转场类型"), disabled: locked, submenu: transitionKinds.map(kind => ({ label: translate(transitionLabels[kind]), checked: kind === current.kind, onClick: () => set(withTransition(clip, kind)) })) },
      { label: translate("时长"), disabled: locked, submenu: [0.3, 0.5, 0.8, 1, 1.5, 2].map(seconds => ({ label: t`${seconds} 秒`, checked: Math.abs(current.duration - seconds) < 1e-3, onClick: () => set({ transition: { ...current, duration: seconds } }) })) },
      ...(transitionDirected.includes(current.kind) ? [{ label: translate("方向"), disabled: locked, submenu: directions.map(direction => ({ label: translate(directionLabels[direction]), checked: (current.direction ?? "left") === direction, onClick: () => set({ transition: { ...current, direction } }) })) }] : []),
      "sep",
      { label: translate("删除转场"), hint: translate("改回硬切"), danger: true, disabled: locked, onClick: () => set({ transition: undefined }) },
    );
  } else if (target.item) {
    const ids = selection.value.includes(target.item) ? selection.value : [target.item];
    const clip = doc.value.clips.find(item => item.id === target.item);
    const text = doc.value.texts.find(item => item.id === target.item);
    const itemTrack = doc.value.tracks.find(track => track.id === (clip ?? text)?.track);
    const place = clip ? places.value.get(clip.id) : text ? { start: text.start, end: text.start + text.duration } : undefined;
    const inside = clip && place && at > place.start && at < place.end;
    items.push(
      ...(clip && isNested(clip) ? [{ label: translate("打开被嵌套的工程"), hint: translate("也可以双击片段"), onClick: () => void openNested(clip.src) }, "sep" as const] : []),
      ...(clip && clip.kind !== "effect" && !isNested(clip) ? [{ label: translate("在源监视器打开"), hint: translate("文件中此片段的入点与出点已标记"), onClick: () => void openSource(clip.src, clip.kind === "image" ? undefined : { in: clip.in, out: clip.out }) }] : []),
      { label: translate("在播放头处切开"), keys: "S", onClick: () => split(ids) },
      ...(clip && canJoin(doc.value, ids) ? [{ label: translate("合并"), hint: translate("与切开的另一段接回"), onClick: () => join(ids) }] : []),
      { label: translate("开头裁到播放头"), keys: "Q", onClick: () => trimToPlayhead("start") },
      { label: translate("结尾裁到播放头"), keys: "W", onClick: () => trimToPlayhead("end") },
      { label: translate("复制一份"), keys: "Ctrl+D", onClick: () => duplicateSelected(ids) },
      ...(itemTrack && place ? [{ label: translate("导出此片段…"), hint: translate("仅此轨、仅此片段的时间"), onClick: () => { exportOptions.value = { only: itemTrack, part: place }; } }] : []),
      { label: (clip ? clip.hidden : text?.hidden) ? translate("显示") : translate("隐藏"), hint: translate("不绘制画面，片段声音照常播放"), onClick: () => toggleFlag("hidden", ids) },
      { label: translate("复制"), keys: "Ctrl+C", onClick: () => copy(ids) },
      ...(clip && clip.kind !== "image" && clip.kind !== "effect" ? [{ label: clip.muted ? translate("取消静音") : translate("静音"), onClick: () => history.set(patchClips(history.content.value, [clip.id], { muted: !clip.muted || undefined })) }] : []),
      ...(clip && clip.kind === "video" && itemTrack?.kind === "video" ? [{ label: translate("分离音频"), hint: translate("声音成为音频轨上的独立片段，与画面联动"), onClick: () => detach(clip.id) }] : []),
      ...(clip && clip.kind !== "effect" && linkable(ids).length > 1 ? [{ label: translate("音画联动"), hint: translate("选中的片段一起移动、修剪、切开和删除"), onClick: () => history.set(linkClips(history.content.value, linkable(ids))) }] : []),
      ...(clip && ids.some(id => doc.value.clips.find(item => item.id === id)?.link) ? [{ label: translate("解除联动"), hint: translate("之后可以单独移动画面或声音"), onClick: () => history.set(unlinkClips(history.content.value, ids)) }] : []),
      ...((text && !text.template) || (clip && clip.kind !== "audio" && clip.kind !== "effect" && itemTrack?.kind === "video" && !itemTrack.magnetic) ? [{
        label: translate("移进安全区"), hint: translate("避开平台的按钮、标题与文案；放不下时缩小"),
        submenu: (Object.keys(safePlatforms) as SafePlatform[]).map(platform => ({ label: translate(safePlatforms[platform]), onClick: () => void audioOps([{ op: "safeZone", platform, ids }], translate("正在调整…")) })),
      }] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "audio") ? [{
        label: translate("只保留精彩片段"), hint: translate("按音量、声音起伏和画面动作挑出最热闹的几段，其余切掉"),
        submenu: ([[3, 5], [5, 3], [1, 15], [1, 30]] as const).map(([count, length]) => ({ label: t`${count} 段，每段约 ${length} 秒`, onClick: () => void audioOps([{ op: "highlightReel", id: clip.id, count, length }], translate("正在分析声音与画面…")) })),
      }] : []),
      ...(clip && clip.kind !== "effect" && itemTrack?.kind === "video" ? [
        { label: translate("填充画面"), submenu: (["fit", "fill", "blur"] as const).map(fit => ({ label: translate({ fit: "适应（黑边）", fill: "填充（裁切）", blur: "适应 + 模糊背景" }[fit]), checked: (clip.fit ?? "fit") === fit, onClick: () => history.set(patchClips(history.content.value, ids, { fit: fit === "fit" ? undefined : fit })) })) },
        { label: translate("做成老照片"), hint: translate("缩小、加白边、叠在模糊背景上，并在角落写日期"), onClick: () => photo(clip.id) },
        { label: translate("放进手机外框"), hint: translate("画面缩进手机屏幕，没有外框时自动添加"), onClick: () => framePhone(clip.id) },
      ] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "image") ? [{
        label: translate("自动调色"), hint: translate("按画面亮度、反差、饱和度自动调整"),
        onClick: () => void audioOps([{ op: "autoColor", ids: ids.filter(id => history.content.value.clips.some(item => item.id === id && (item.kind === "video" || item.kind === "image"))) }], translate("正在分析画面…")),
      }] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "audio") && ids.filter(id => history.content.value.clips.some(item => item.id === id && (item.kind === "video" || item.kind === "audio"))).length > 1 ? [{
        label: translate("多机位同步（按声音对齐）"), hint: translate("以右键的片段为准，其他选中片段移到上方各自的轨道并对齐"),
        onClick: () => void audioOps([{ op: "multicamSync", reference: clip.id, ids: ids.filter(id => id !== clip.id && history.content.value.clips.some(item => item.id === id && (item.kind === "video" || item.kind === "audio"))) }], translate("正在对齐声音…")),
      }] : []),
      ...(clip && clip.kind === "video" && itemTrack?.kind === "video" ? [{
        label: translate("自动跟随主体（换画幅）"), hint: translate("横屏素材放进竖屏（或反过来）时，取景自动跟着人物移动"),
        onClick: () => void audioOps([{ op: "reframe", ids: ids.filter(id => history.content.value.clips.some(item => item.id === id && item.kind === "video")) }], translate("正在分析画面…")),
      }] : []),
      ...(clip && clip.kind === "video" && itemTrack?.kind === "video" && inside ? [{ label: translate("在播放头处定格"), hint: translate("把这一帧保持 2 秒后继续播放"), onClick: () => void freezeFrame(clip.id) }] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "audio") ? [{
        label: translate("文稿"), submenu: [
          { label: translate("打开文稿（逐词转写）"), hint: translate("像改文档一样删字剪视频"), onClick: () => { selection.value = [clip.id]; inspectorOpen.value = true; transcriptOpen.value = true; } },
          { label: translate("清理口癖与重复"), hint: translate("嗯、呃、um 与紧接着重说的词组"), onClick: () => void audioOps([{ op: "cleanSpeech", id: clip.id }], translate("正在转写…")) },
          { label: translate("按对白生成字幕"), onClick: () => void audioOps([{ op: "speechSubtitles", ids: [clip.id], preset: captionPreset.value in captionPresets ? captionPreset.value : undefined, karaoke: captionKaraoke.value === "1" }], translate("正在转写…")) },
        ],
      }] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "audio") ? [{
        label: translate("人声分离"), submenu: [
          { label: translate("人声与伴奏分到两条音轨"), hint: translate("本地 BS-Roformer，原片段静音"), onClick: () => void separateClip(clip.id, "both") },
          { label: translate("只保留人声（去背景音乐）"), onClick: () => void separateClip(clip.id, "voice") },
          { label: translate("只保留伴奏（去人声）"), onClick: () => void separateClip(clip.id, "music") },
        ],
      }] : []),
      ...(clip && clip.kind === "video" ? [{
        label: translate("镜头检测"), submenu: [
          { label: translate("在镜头切换处切开"), onClick: () => void audioOps([{ op: "splitScenes", id: clip.id }], translate("正在检测镜头…")) },
          { label: translate("在镜头切换处加标记"), onClick: () => void audioOps([{ op: "sceneMarkers", id: clip.id }], translate("正在检测镜头…")) },
          { label: translate("灵敏检测（含渐变）并切开"), hint: translate("阈值 0.15，叠化等渐变转场也会切开"), onClick: () => void audioOps([{ op: "splitScenes", id: clip.id, threshold: 0.15 }], translate("正在检测镜头…")) },
        ],
      }] : []),
      ...(clip && (clip.kind === "video" || clip.kind === "audio") ? [{
        label: translate("声音分析"), submenu: [
          { label: translate("去除静音停顿"), onClick: () => void audioOps([{ op: "removeSilence", id: clip.id }], translate("正在检测静音…")) },
          { label: translate("检测节拍并标记"), onClick: () => void audioOps([{ op: "beatMarkers", id: clip.id }], translate("正在检测节拍…")) },
          { label: translate("只标记每小节重拍"), onClick: () => void audioOps([{ op: "beatMarkers", id: clip.id, downbeats: true }], translate("正在检测节拍…")) },
          { label: translate("按节拍卡点 V1"), onClick: () => void audioOps([{ op: "cutToBeats", id: clip.id }], translate("正在检测节拍…")) },
          { label: ids.length > 1 ? t`响度标准化 ${ids.length} 项（-14 LUFS）` : translate("响度标准化（-14 LUFS）"), onClick: () => void audioOps([{ op: "normalizeLoudness", ids: ids.filter(id => doc.value.clips.some(item => item.id === id && (item.kind === "video" || item.kind === "audio"))) }], translate("正在测量响度…")) },
        ],
      }] : []),
      ...(clip && clip.kind !== "effect" ? [{ label: translate("在文件夹中显示"), onClick: () => reveal(clip.src) }] : []),
      "sep",
      { label: ids.length > 1 ? t`删除 ${ids.length} 项` : translate("删除"), keys: "Del", danger: true, onClick: () => removeSelected(ids) },
      { label: translate("波纹删除"), keys: "Shift+Del", hint: translate("删除并合拢空隙"), danger: true, onClick: () => rippleSelected(ids) },
    );
  } else {
    const gap = target.track && !target.track.magnetic && !target.track.locked ? gapAt(doc.value, target.track.id, at) : null;
    items.push(
      { label: translate("把播放头移到这里"), onClick: () => seek(at) },
      ...(gap ? [{ label: t`合拢此空隙（${(gap.end - gap.start).toFixed(2)} 秒）`, hint: translate("此轨后面的内容前移"), onClick: () => history.set(value => closeGaps(value, target.track!.id, at)) }] : []),
      ...(target.track?.kind === "text" ? [{ label: translate("在此添加文字"), keys: "T", onClick: () => addText(at, target.track!.id) }] : []),
      { label: translate("在此添加标记"), keys: "M", onClick: () => addMarker(at) },
      { label: translate("在此标记入点"), keys: "I", onClick: () => markProgram("in", at) },
      { label: translate("在此标记出点"), keys: "O", onClick: () => markProgram("out", at) },
      ...(range.value.in !== null || range.value.out !== null ? [
        { label: translate("提升入点到出点"), keys: ";", onClick: () => cutRange(false) },
        { label: translate("提取入点到出点"), keys: "'", hint: translate("并合拢空隙"), onClick: () => cutRange(true) },
        { label: translate("清除入点与出点"), keys: "Alt+X", onClick: () => setRange(noRange) },
      ] : []),
      { label: translate("在播放头处切开所有轨道"), keys: "Shift+S", onClick: splitAll },
      {
        label: translate("全部移进安全区"), hint: translate("字幕、贴纸、画中画避开平台界面，字幕再避开同时出现的图形"),
        submenu: (Object.keys(safePlatforms) as SafePlatform[]).map(platform => ({ label: translate(safePlatforms[platform]), onClick: () => void audioOps([{ op: "safeZone", platform }], translate("正在调整…")) })),
      },
      ...(clipboard ? [{ label: translate("粘贴"), keys: "Ctrl+V", onClick: paste }] : []),
      { label: translate("从画布挑选素材…"), hint: translate("放入源监视器"), onClick: () => { canvasPickerVisible.value = true; } },
      {
        label: translate("嵌套剪辑工程"), hint: translate("把另一个剪辑工程作为一个片段放在这里"), disabled: !otherProjects.value.size,
        submenu: [...otherProjects.value].map(path => ({ label: path.replace(/\.json$/i, ""), onClick: () => void addFiles([path], target.track?.kind === "video" && !target.track.locked ? target.track : magneticTrack(history.content.value), at) })),
      },
    );
  }
  if (target.track && !target.item && !target.transition) {
    const track = target.track;
    items.push(
      "sep",
      { label: translate("导出此轨…"), hint: track.kind === "audio" ? translate("仅此轨声音，WAV 或 MP3") : track.kind === "text" ? translate("仅此轨文字叠在背景上") : translate("仅此轨的画面与声音"), onClick: () => { exportOptions.value = { only: track }; } },
      { label: t`重命名 ${track.name}…`, onClick: () => void ElMessageBox.prompt(translate("名称"), translate("重命名轨道"), { inputValue: track.name, inputValidator: value => !!value.trim() || translate("请输入名称") }).then(({ value }) => { if (currentSession(session)) history.set(patchTracks(history.content.value, track.id, { name: value.trim() })); }, () => {}) },
      ...(track.kind === "text" ? [{ label: translate("导出为 .srt"), onClick: () => exportSrt(track) }] : []),
      ...(!track.magnetic && !track.locked ? [{ label: t`合拢 ${track.name} 上的所有空隙`, onClick: () => history.set(value => closeGaps(value, track.id)) }] : []),
      ...(heights.value[track.id] ? [{ label: translate("恢复默认高度"), onClick: () => setHeight(track.id, null) }] : []),
      { label: translate("添加轨道"), submenu: (["video", "audio", "text"] as const).map(kind => ({ label: translate({ video: "视频轨", audio: "音频轨", text: "文字轨" }[kind]), onClick: () => history.set(addTrack(history.content.value, kind).doc) })) },
      ...(!track.magnetic ? [{ label: t`删除 ${track.name}`, danger: true, onClick: () => deleteTrack(track) }] : []),
    );
  }
  menu.value = { x: event.clientX, y: event.clientY, items };
}

function assetMenu(event: MouseEvent, path: string) {
  const kind = mediaKind(path);
  const items: MenuItem[] = [
    isNestedPath(path)
      ? { label: translate("打开这个剪辑工程"), onClick: () => void openNested(path) }
      : { label: translate("在源监视器打开"), hint: translate("标记入出点后插入或覆盖"), onClick: () => void openSource(path) },
    "sep",
    ...(kind === "audio" ? [{ label: translate("添加到播放头处的音频轨"), onClick: () => void addFiles([path], firstTrack("audio"), now()) }] : [
      { label: translate("添加到 V1 末尾"), onClick: () => void addFiles([path], magneticTrack(history.content.value), null) },
      ...doc.value.tracks.filter(track => track.kind === "video" && !track.magnetic && !track.locked).map(track => ({ label: t`添加到 ${track.name} 的播放头处`, onClick: () => void addFiles([path], track, now()) })),
      ...(kind === "video" ? [{ label: translate("把声音添加到播放头处的音频轨"), onClick: () => void addFiles([path], firstTrack("audio"), now()) }] : []),
    ]),
    "sep",
    { label: translate("在文件夹中显示"), onClick: () => reveal(path) },
    { label: translate("复制路径"), onClick: () => void navigator.clipboard?.writeText(path) },
  ];
  menu.value = { x: event.clientX, y: event.clientY, items };
}

// ---- 拖动调整面板 ----

function startResize(event: PointerEvent, which: "assets" | "inspector" | "timeline" | "source") {
  if (event.button !== 0) return;
  event.preventDefault();
  const [x0, y0] = [event.clientX, event.clientY];
  const start = { assets: assetsWidth.value, inspector: inspectorWidth.value, timeline: timelineHeight.value, source: sourceShare.value }[which];
  const total = monitorsElement.value?.offsetWidth ?? 1;
  resizing.value = true;
  const move = (moveEvent: PointerEvent) => {
    const dx = moveEvent.clientX - x0;
    const dy = moveEvent.clientY - y0;
    if (which === "assets") assetsWidth.value = Math.round(Math.min(640, Math.max(240, start + dx)));
    else if (which === "inspector") inspectorWidth.value = Math.round(Math.min(640, Math.max(240, start - dx)));
    else if (which === "timeline") timelineHeight.value = Math.round(Math.min(innerHeight - 260, Math.max(140, start - dy)));
    else sourceShare.value = Math.min(0.8, Math.max(0.2, start + dx / total));
  };
  const up = () => {
    resizing.value = false;
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

// ---- 快捷键 ----

const shortcuts: [string | ReturnType<typeof msg>, ReturnType<typeof msg>][] = [
  ["Space", msg`播放 / 暂停`], ["J / K / L", msg`倒放（再按加速）/ 停止 / 正放（再按加速）`],
  ["← →", msg`前后一帧（Shift：一秒）`], ["↑ ↓", msg`上一个 / 下一个编辑点`], ["Home / End", msg`开头 / 结尾`],
  ["I / O", msg`在当前监视器标记入点 / 出点（Shift：跳转，Alt+X：清除）`], [", / .", msg`把源监视器的区间插入 / 覆盖到播放头处`],
  ["; / '", msg`提升 / 提取节目入点到出点（提取会合拢）`],
  ["S / C", msg`在播放头处切开选中项（或 V1 片段）`], ["Shift+S / Ctrl+K", msg`切开所有未锁定轨道`],
  ["Q / W", msg`片段开头 / 结尾裁到播放头`], ["Delete", msg`删除选中项（V1 片段会带走其下内容并同步前移）`], ["Shift+Delete", msg`波纹删除：合拢空隙`],
  ["Ctrl+C / X / V / D", msg`复制 / 剪切 / 在播放头处粘贴 / 复制一份`], ["Ctrl+A", msg`全选`], [msg`在轨道空白处拖动`, msg`框选（Shift 追加）`],
  ["T", msg`在播放头处添加文字`], ["M", msg`在播放头处添加标记`], ["N", msg`开关吸附`], ["F", msg`节目监视器全屏`],
  ["Ctrl+Z / Ctrl+Shift+Z", msg`撤销 / 重做`], ["Ctrl+滚轮", msg`缩放时间线`], ["Esc", msg`取消选择`],
];

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

function keydown(event: KeyboardEvent) {
  if (!active.value || !projectPath.value || isTyping(event.target) || menu.value || exportOptions.value || canvasPickerVisible.value || shortcutsVisible.value || watching.value) return;
  if (document.querySelector(".el-overlay-message-box, .el-message-box") || !panelElement.value?.offsetParent) return;
  if ((event.target as HTMLElement)?.closest?.("#agentPanel, .floatingAgent")) return;
  const modifier = event.ctrlKey || event.metaKey;
  const frame = 1 / doc.value.fps;
  const key = event.key.toLowerCase();
  const control = sourceControl.value;
  if (modifier && key === "z") {
    event.preventDefault();
    if (event.shiftKey) history.redo();
    else history.undo();
  } else if (modifier && key === "y") {
    event.preventDefault();
    history.redo();
  } else if (modifier && key === "c") copy();
  else if (modifier && key === "x") {
    copy();
    removeSelected();
  } else if (modifier && key === "v") {
    event.preventDefault();
    paste();
  } else if (modifier && key === "d") {
    event.preventDefault();
    duplicateSelected();
  } else if (modifier && key === "a") {
    event.preventDefault();
    selection.value = [...doc.value.clips.map(clip => clip.id), ...doc.value.texts.map(text => text.id)];
  } else if (modifier && key === "k") {
    event.preventDefault();
    splitAll();
  } else if (modifier) return;
  else if (event.altKey && key === "x") {
    if (source.value && focus.value === "source") setMarks(source.value.path, { in: null, out: null });
    else setRange(noRange);
  } else if ((key === "i" || key === "o") && (focus.value === "program" || !source.value || !control)) {
    event.preventDefault();
    if (event.shiftKey) seek(key === "i" ? range.value.in ?? 0 : range.value.out ?? length.value);
    else markProgram(key === "i" ? "in" : "out");
  } else if ((key === "i" || key === "o") && source.value && control) {
    event.preventDefault();
    if (event.shiftKey) control.seek(key === "i" ? marks.value.in ?? 0 : marks.value.out ?? source.value.clip.srcDuration ?? source.value.clip.out);
    else setMarks(source.value.path, markAt(marks.value, key === "i" ? "in" : "out", control.time()));
  } else if (event.key === ";" || event.key === "'") cutRange(event.key === "'");
  else if (key === "j" || key === "l") {
    event.preventDefault();
    if (focus.value === "source" && control) control.toggle();
    else shuttle(key === "l" ? 1 : -1);
  } else if (key === "n") snapping.value = !snapping.value;
  else if (key === "f") fullScreen();
  else if (event.key === "?") shortcutsVisible.value = true;
  else if (event.key === "," || event.key === ".") {
    if (source.value) putSource(event.key === "," ? "insert" : "overwrite");
  } else if (key === "q" || key === "w") trimToPlayhead(key === "q" ? "start" : "end");
  else if (focus.value === "source" && control && (event.key === " " || key === "k" || event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    if (event.key === " " || key === "k") control.toggle();
    else control.seek(control.time() + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : frame));
  } else if (key === "k") {
    playing.value = false;
    rate.value = playRate.value;
  } else if (event.key === " ") {
    event.preventDefault();
    togglePlay();
  } else if (key === "s" && event.shiftKey) splitAll();
  else if (key === "s" || key === "c") split();
  else if ((event.key === "Delete" || event.key === "Backspace") && event.shiftKey) rippleSelected();
  else if (event.key === "Delete" || event.key === "Backspace") removeSelected();
  else if (key === "t") {
    event.preventDefault();
    addText();
  } else if (key === "m") addMarker(playing.value ? Math.max(0, now() - audioLatency()) : now());
  else if (event.key === "ArrowLeft") {
    event.preventDefault();
    seek(now() - (event.shiftKey ? 1 : frame));
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    seek(now() + (event.shiftKey ? 1 : frame));
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    jump(-1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    jump(1);
  } else if (event.key === "Home") seek(0);
  else if (event.key === "End") seek(length.value);
  else if (event.key === "Escape") selection.value = [];
}

function pauseAll() {
  playing.value = false;
  recording.value?.stop();
  panelElement.value?.querySelectorAll("video, audio").forEach(element => (element as HTMLMediaElement).pause());
}

onMounted(async () => {
  addEventListener("keydown", keydown);
  await loadProjects();
  const last = localStorage.getItem(storage(`last:${directory}`));
  const initial = projects.value?.find(item => item.path === last)?.path ?? projects.value?.[0]?.path;
  if (initial) await openProject(initial);
  ready.value = true;
});
onActivated(() => {
  active.value = true;
  refresh.value++;
});
onDeactivated(() => {
  active.value = false;
  pauseAll();
  void flushSave().catch(() => {});
});
onBeforeUnmount(() => {
  disposed = true;
  ++opening;
  void flushSave().catch(() => {});
  removeEventListener("keydown", keydown);
  pauseAll();
  clearInterval(recordingTimer);
  media.dispose();
});

defineExpose({ ready, flushSave, cancelSave, agentCall, folders: videoFolders });
</script>

<style lang="scss">
.qaList {
  max-height: 360px;
  overflow: auto;
  font-size: 12px;
  p { margin: 0 0 6px; }
  .qaHead { color: var(--el-text-color-secondary); }
  .qaIssue { display: flex; gap: 6px; align-items: flex-start; justify-content: space-between; }
  .qaIssue.error span { color: var(--el-color-danger); }
  .qaIssue.warning span { color: var(--el-color-warning-dark-2); }
}

.videoPanel {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 60px calc(var(--agentWidth, 0px) + 10px) 10px 10px;
  gap: 8px;
  overflow: hidden;
  background: var(--el-bg-color-page);
  color: var(--el-text-color-primary);

  &.resizing { cursor: col-resize; user-select: none; }

  .lockBanner {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--el-border-radius-base);
    background: var(--el-bg-color);
    color: var(--el-text-color-secondary);
    font-size: 12px;

    &.locked { border-color: var(--el-color-warning-light-5); background: var(--el-color-warning-light-9); color: var(--el-text-color-primary); }
    .lockDot { flex-shrink: 0; width: 8px; height: 8px; border-radius: 50%; }
    .headIcon { display: inline-flex; padding: 2px; border: none; background: none; color: inherit; cursor: pointer; }
  }

  // 别人在剪：属性面板只能看，不能改（修改本身也会被拒绝）。
  &.readOnly .inspectorBody :is(input, textarea, select, button, .el-slider, .el-select, .el-switch, .el-input-number, .el-color-picker, .el-radio-group, .el-checkbox, .el-segmented) { pointer-events: none; }

  .spacer { flex: 1; }

  .videoHead {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 6px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--el-border-radius-base);
    background: var(--el-bg-color);
    font-size: 12px;

    .projectTrigger { max-width: 280px; font-weight: 600; }
    .projectName { overflow: hidden; text-overflow: ellipsis; }
    .saveState { color: var(--el-text-color-secondary); }
    .saveState.unsaved, .saveState.saving { color: var(--el-color-warning); }
    .saveState.error { color: var(--el-color-danger); }
    .headNote { display: inline-flex; align-items: center; gap: 4px; overflow: hidden; color: var(--el-text-color-secondary); white-space: nowrap; }
    .recordBadge { padding: 2px 8px; border: none; border-radius: 10px; background: var(--el-color-danger); color: #fff; font-size: 11px; cursor: pointer; }
    .el-button + .el-button { margin-left: 0; }

    .exportBadge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 420px;
      overflow: hidden;
      white-space: nowrap;

      &.done { color: var(--el-color-success); }
      .exportError { overflow: hidden; color: var(--el-color-danger); text-overflow: ellipsis; }
      .qaBadge { color: var(--el-text-color-secondary); }
      .progressBar { width: 90px; height: 6px; overflow: hidden; border-radius: 3px; background: var(--el-fill-color-darker); }
      .progressBar span { display: block; height: 100%; background: var(--el-color-primary); }
    }
  }

  .headIcon, .barIcon {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 28px;
    padding: 0 4px;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--el-text-color-regular);
    font-size: 14px;
    cursor: pointer;

    &:hover:not(:disabled) { background: var(--el-fill-color-light); }
    &:disabled { opacity: 0.4; cursor: default; }
    &.on { background: color-mix(in srgb, var(--el-color-primary) 14%, transparent); color: var(--el-color-primary); }
    &.play { color: var(--el-color-primary); }
  }

  .videoEmpty {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--el-text-color-secondary);
    font-size: 13px;
    text-align: center;
  }

  .videoCard {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--el-border-radius-base);
    background: var(--el-bg-color);
  }

  .videoUpper { display: flex; flex: 1; gap: 8px; min-height: 0; }
  .assetsCard, .inspectorCard { flex-shrink: 0; }
  .previewCard { flex: 1; }

  .paneHandle {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 10;
    width: 6px;
    cursor: col-resize;

    &.right { right: 0; }
    &.left { left: 0; }
    &:hover { background: color-mix(in srgb, var(--el-color-primary) 30%, transparent); }
  }

  .monitors { display: flex; flex: 1; min-height: 0; }
  .sourcePane { display: flex; flex-shrink: 0; min-width: 0; }
  .monitorSplit { width: 5px; flex-shrink: 0; cursor: col-resize; background: var(--el-border-color-lighter); }
  .programPane { display: flex; flex: 1; flex-direction: column; min-width: 0; border: 1px solid transparent; }
  .programPane.active { border-color: color-mix(in srgb, var(--el-color-primary) 50%, transparent); }
  .programPane .scrubBar { margin-top: 8px; }

  .previewBar {
    display: flex;
    align-items: center;
    gap: 2px;
    min-height: 38px;
    padding: 0 8px;
    font-size: 12px;

    .timecode { font-variant-numeric: tabular-nums; }
    .total { color: var(--el-text-color-secondary); }
    .rateBadge { margin-left: 6px; color: var(--el-color-warning); }
    .zoomPick { width: 110px; }
    .ratePick { width: 72px; }
    .guidePick { width: 140px; margin-left: 4px; }
  }

  .rowsHandle { flex-shrink: 0; height: 4px; margin: -4px 0; cursor: row-resize; }
  .rowsHandle:hover { background: color-mix(in srgb, var(--el-color-primary) 30%, transparent); }
  .timelineCard { flex-shrink: 0; }

  .timelineToolbar {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 2px;
    min-height: 36px;
    padding: 0 6px;
    overflow-x: auto;
    border-bottom: 1px solid var(--el-border-color-lighter);

    .toolbarSeparator { width: 1px; height: 18px; margin: 0 4px; background: var(--el-border-color); }
    .framePill { padding: 2px 8px; border-radius: 10px; background: var(--el-fill-color-light); color: var(--el-text-color-secondary); font-size: 11px; white-space: nowrap; }
    .ppsSlider { width: 110px; margin: 0 6px; }
    .el-button + .el-button { margin-left: 0; }
  }
}

.projectPicker {
  .pickerToolbar { display: flex; align-items: center; gap: 4px; margin-bottom: 6px; font-weight: 600; }
  .spacer { flex: 1; }
  .pickerEmpty { padding: 10px 4px; color: var(--el-text-color-secondary); font-size: 12px; }
  .projectRow {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 5px;
    cursor: pointer;

    &:hover { background: var(--el-fill-color-light); }
    &.active { color: var(--el-color-primary); }
    .projectRowName { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .el-button + .el-button { margin-left: 0; }
  }
}

.shortcutTable {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;

  td { padding: 5px 8px; border-bottom: 1px solid var(--el-border-color-lighter); }
  kbd { padding: 1px 6px; border: 1px solid var(--el-border-color); border-radius: 4px; background: var(--el-fill-color-light); font-family: inherit; font-size: 12px; white-space: nowrap; }
}

.watchMedia { display: block; width: 100%; max-height: 70vh; }
</style>
