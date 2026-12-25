# Muse Video 2: directing a shot, a scene, or a continuation

Use this guide only for Meta Muse Video 2. It adapts [Meta's prompting guide](https://dev.meta.ai/docs/skills/muse-video-2-guide) to v118. The examples are original. They illustrate choices, not required API syntax. The English writing convention, the approval gates and the 15-second ceiling are **v118 rules**, not Meta requirements.

**Write all execution directions in English**, including camera, action, sound, delivery and transitions. Preserve each approved spoken line, OS/VO line and visible inscription verbatim in its original language and script. Do not translate, romanize, localize or repeat it. If a Chinese review translation is requested, keep it outside the execution prompt and disconnected from the generation node.

Follow the [shared constraints](videoPromptCraft.md), the approved visual style and [performance guidance](foyegeDialogueFlow.md). Keep the [video preparation, generation and acceptance gates](../videoProduction.md) separate. A prompt request is not permission to generate, retry, edit a source file or create a new asset.

## 1. Choose the job and verify the inputs

Ask what the reference is supposed to control. The same clip can be the footage to change, a movement to borrow, or the history of a new shot. These are different jobs.

| Desired result | Use | Tell the model |
|---|---|---|
| A new scene without media | Text only, section 2 | What is visible at the start, what changes, where the camera ends |
| A recurring actor, location, object or keyframe | Image references, section 3 | Which property each image owns and when it applies |
| A speaker or an existing recording | Audio references, section 4 | Whether to borrow a voice or retain the recording itself |
| The same footage with a change | Video edit, section 5 | What to replace and what must survive the edit |
| A new performance following another clip | Motion reference, section 6 | Which movements, framing or timing to borrow |
| A finished shot from a blockout | Previs reference, section 7 | Which proxies map to which actors and set pieces |
| New footage after the last frame | Dedicated `previous_video`, section 8 | Only what happens next |
| Several connected units or a repair | Plan the joins, sections 9–10 | One executable prompt per approved unit |

### Keep host references separate from Meta tags

In Toonflow, read back the [actual ordered input list](../canvasOperations.md). Use `{{ref N}}` across media types. In a **direct Meta prompt** use case-sensitive, one-based tags in attachment order **within each type**. Never paste both forms into one prompt. The following example assumes these exact attachments; no number is permanent.

| Host input | Native tag | Role in this example |
|---|---|---|
| `{{ref 1}}` | `@Image1` | Mei's character sheet |
| `{{ref 2}}` | `@Audio1` | Mei's speaking voice, not the words to repeat |
| `{{ref 3}}` | `@Image2` | Shop layout and lighting |
| `{{ref 4}}` | `@Video1` | Camera path only |
| `{{ref 5}}` | `@Image3` | Jun's character sheet |
| `{{ref 6}}` | `@Audio2` | Jun's speaking voice |

Verify that the adapter actually sends each attachment and resolves the tags. Recheck after any reorder. A filename, an unready input or a text node containing a URL is not a media binding. If a capability or mapping is uncertain, deliver a draft with the unresolved dependency in the review notes. Do not silently drop inputs or substitute a different mode. Examples below use **local** input lists unless they refer to this table.

### Preflight: limits are not creative targets

Check the live provider first. The [Meta API schema](https://dev.meta.ai/docs/api-reference/videos/schemas) and [generation documentation](https://dev.meta.ai/docs/muse-video) describe the native endpoint, not every reseller or node.

- Native duration: 4–30 whole seconds. For v118 use the intersection of the actual mode, the native range and the **15-second unit limit**. Around 10 seconds is a useful planning target, not a reason to alter an approved cut. Return incompatible durations or crowded dialogue to planning.
- Native references: up to 20 images (fewer may fit at longer durations), five ordinary videos and five audio clips. The combined input video budget is 30 seconds including `previous_video`; that separate input does not consume an ordinary video slot. Audio has a separate 128 MiB combined limit. Check current allowances before submission.
- Native video inputs: MP4/MOV, at least four seconds each, exactly 24 fps, rotation baked into pixels. Check supported dimensions: 1280×720, 720×1280, 960×720, 720×960, 720×720 or 1680×720. A continuation source must match the requested output dimensions. A camera preview that plays locally is not necessarily a valid input.
- When preparing an authorized derivative, preserve the original. Apply orientation before resizing, keep audio in sync and resize once. Crop only where no important action or text is lost. Pad full-body motion footage instead of clipping hands or feet.

## 2. Direct a scene in time

Start with the approved scene, not a list of quality adjectives. Locate the subject relative to a stable landmark. Describe a visible trigger, a response and a state the next shot can inherit. Keep a useful user description close to its original meaning. Translate direction, not dialogue. Remove explanations the viewer cannot see or hear.

**One continuous take:** specify the opening composition, one motivating movement and its stopping point. Use “one continuous shot, no cuts” when uninterrupted motion matters. A focus change, a pan and a cut are different instructions. Do not ask for a reverse angle mid-take without a physical camera path.

**Example — text only, six seconds**

~~~text
S03 | 0–6 s | One continuous shot, no cuts. From inside a parked bus, hold a close view of rain on the side window. Track slowly right with a sliding bead of water. As the bead leaves the frame, shift focus through the glass to the bus stop sign. Settle with the lettering "中央车站" sharp and centered. Rain taps the window over a steady engine idle. No speech, no music.
~~~

**Multiple shots:** declare shared conditions once. Give every approved shot its own ID, interval, framing, action and exit state. At each real cut, name the transition and the new view. A timestamp alone does not make a cut. Put the spoken beat next to the action it affects. Do not append a second transcript.

**Example — ten seconds, using all six inputs in section 1**

~~~text
Mei from {{ref 1}} stands behind the counter on screen left. Jun from {{ref 5}} faces her from the customer side on screen right. Use {{ref 3}} for the shop layout and fluorescent light. Match only the opening camera move from {{ref 4}}.

S07 | 0–5 s | Eye-level medium two-shot. Push in as Mei counts the notes. Jun rubs the edge of a receipt between his fingers. Mei stops on the last note and looks up at him before turning her head.
1.5–4.5 s: Mei speaks Malaysian Mandarin in the voice from {{ref 2}}: "你做么没有跟我讲？"
Before she finishes, Jun's fingers stop moving. His lips stay closed.

S08 | 5–10 s | Hard cut to a close-up of Jun on the same side of the axis, looking screen left. The receipt is still in his hand. His eyes drop to it, then return to Mei.
6–9 s: Jun replies in Malaysian Mandarin in the voice from {{ref 6}}: "我以为你知道了。"
Hold on Jun as the paper slowly straightens between his fingers.

The ceiling fan hums across the cut. A faint paper rustle as the receipt straightens. No music or dialogue subtitles.
~~~

Timestamps guide rhythm, not frame accuracy. Check the speaking time, reaction time and last hold against the actual unit. If an exact frame is critical, identify it for controlled animation or editing rather than promising it in a prompt.

## 3. Give each image a job

| Reference | Specify | Watch for |
|---|---|---|
| Character sheet | Name, face, body proportions, wardrobe and relevant angles | A sheet is one identity, not several people or a split-screen layout |
| Prop or product | Shape, scale, material, distinctive marks and the face visible at each turn | A front view cannot establish an unseen engraving on the back |
| Set | Fixed landmarks, entrances, light direction and relative positions | Do not inherit incidental people or an unintended camera angle |
| Style | The desired palette, surface treatment or lighting only | Keep subject identity and composition with their own references |
| Shot image | Opening composition, a waypoint or an ending state | First in upload order does not mean first frame |

Prefer a small, coherent set. Meta suggests keeping detailed subjects to roughly ten or fewer when fidelity matters; this is not the upload limit. Use views that explain what the camera will reveal. If a keyframe contradicts the approved face or costume, flag the image for correction. More text rarely resolves contradictory pictures.

**Character cards.** Treat all panels of the standard card as views of one person. For the v118 single-face three-panel card, use one tag and say: `The left panel of {{ref 1}} defines Mei's face, the center defines her build and front clothing, and the right defines her hair and clothing from behind. Show one complete person in the scene.` Do not turn the cropped center panel into an anatomical instruction.

**Keyframes.** In native syntax, `Open on @Image1` assigns an opening, not a permanent pose. For one approved first-frame shot, describe the first change after that image. For multiple anchors, say how the subject travels between them. For a storyboard, map each new opening to its own cut and give the final shot a separate ending. Do not invent missing frames or treat a reference as a guaranteed pixel lock.

**Example — first, intermediate and final images in that order**

~~~text
S12 | 0–8 s | Open on {{ref 1}}. In one continuous overhead shot, the left hand turns the tin clockwise on the table. Near 4 s, pass through the side view in {{ref 2}}, with the seam facing the camera. Ease into the composition of {{ref 3}} by 7 s and hold it. The lid reads "春茶" above "250 g", centered on two lines. Only the soft scrape of metal against wood. No speech or music.
~~~

Quote essential lettering even when it appears in an image. Specify the surface, line breaks, order and readable hold. Distinguish printed text from subtitles; never suppress a required sign with a blanket ban on text. Check spelling and numbers on actual frames.

## 4. Direct speech, accent and sound

Decide whether the input is a **voice example** or a **finished recording**. The former supplies who speaks new words; the latter already contains the performance. Do not issue both instructions for the same line.

### New dialogue, with or without a voice sample

- For each utterance, put the time, speaker, language, optional voice reference and exact quoted line together. Use the approved character name consistently. Keep an intentional repeat only where the script calls for a second utterance.
- With a voice sample, prefer an authorized, clean 10–12 second recording of one speaker without overlapping speech or background music. Reattach the same sample across clips. Avoid competing descriptions of pitch, age or vocal texture. Direct the beat through timing, gaze and breath instead.
- Without a sample, state the approved language, regional variety and delivery in plain English. Do not imply a voice is locked. A location or a character's appearance does not establish an accent.
- For two speakers, assign separate samples by name. Make the listening action visible. A reaction shot changes whose face is seen, not whose voice is heard. For OS, identify the off-screen source; for VO, identify the narrator and keep visible mouths independent of the narration.

**Malaysian Mandarin — v118 examples, not a guaranteed accent control.** Use only when requested for this speaker. Choose one alternative for a given utterance, never both. Do not add particles, rewrite vocabulary or introduce code-switching to manufacture an accent.

~~~text
Without a sample: 1–4 s: Mei glances up from the receipt and asks in conversational Malaysian Mandarin with a natural Malaysian Chinese accent, "你等下有空吗？"
With a sample: 1–4 s: Mei glances up from the receipt and asks in Malaysian Mandarin using the voice from {{ref 1}}: "你等下有空吗？"
~~~

If the approved line already mixes languages, retain the exact switches: `Jun speaks Malaysian Mandarin, switching naturally to English for the words already in the line: "你 meeting 完了再 call 我。"` Verify the pronunciation with a suitable listener. A matching regional sample is more useful than piling on accent labels.

**Off-screen example:** `2–5 s: Jun, off screen behind the door, says in Mandarin, "等我一下。" Stay on Mei. Her fingers pause on the latch; her mouth stays closed.`

### Preserve an existing recording

For an authorized recording supplied by the user, align the visible action and speaker intervals to the recording. If the current mode supports soundtrack preservation, put the instruction on its own final line, for example `Keep the audio from {{ref 1}} unchanged.` The reference may be the original video or a separate recording; identify which. Do not request soundtrack copying with `previous_video`. Do not assume the returned audio is bit-identical. If exact fidelity is required, retain the source for a separately approved post-production sync.

### Sound design

State what starts, stops or bridges a cut. Name the source and distance of a key effect. Default to approved dialogue, room tone and action sounds, with no added music. “No speech” still permits room tone; “no dialogue subtitles” does not mute speech. Do not request silence when the scene depends on a sound cue.

## 5. Edit existing footage rather than extending it

Use an ordinary video reference, not `previous_video`. Describe the change first, then protect only the elements that matter. Overconstraining every pixel can suppress the edit. Match the source interval and duration when the goal is a like-for-like replacement.

- **Restyle:** `Restyle {{ref 1}} as a dry-brush ink drawing, not a continuation. Keep the original walk and camera timing. Let the paper texture show in the shadows.`
- **Replace one subject:** `In {{ref 1}}, replace only the person behind the counter with Mei from {{ref 2}}. Keep the handoff timing and the customer's position. The receipt passes between their fingers at the same moment.` Check occlusion, shadows, reflections and hands.
- **Remove an overlay:** identify the subtitle band and the underlying surface. Preserve required signs and logos. Avoid pre-blurring the source. For a difficult visual change, propose an approved edited still as the target look before rerunning the full clip.

Specify whether source audio is retained or replaced. Do not ask for a new line and unchanged source speech at the same time.

## 6. Transfer motion without importing the performer

Use short directions. Assign identity to the image and movement to the clip. Say whether the reference also controls camera movement, framing or just body mechanics. Keep feet, hands, contact points and the relevant partner visible. Preserve lead-in and recovery when they carry the weight shift.

~~~text
S16 | 0–6 s | Mei from {{ref 1}} follows the footwork and timing of the performer in {{ref 2}}. Keep Mei's own clothes. Hold a fixed full-body view, including both feet through the turn. She ends in profile facing screen right. Footfalls on wood, no speech or music.
~~~

Check direction, planted feet, hand contact and recovery separately from face fidelity. If motion drifts, isolate the difficult beat for review before adding prose. Several takes may help, but each costs another generation. Never start a batch without approval.

## 7. Translate Blender previs into a finished shot

Only use [Blender previs](../blenderPrevis.md) when requested and approved. Choose the clean export without labels or subtitles. An empty set can guide a camera; color-coded proxies convey blocking and timing. A simple proxy cannot specify finger placement or fine joint motion. Describe missing performance from the storyboard, not from imagined rig data.

1. Match every visible proxy to its approved character or object. Specify facing if the proxy is rotationally symmetric. Use images for finished appearance, never the blockout's materials.
2. Name the dimensions of motion to follow: camera path, actor positions, crossings, cuts and timing. Do not narrate a conflicting second camera move. Describe dialogue and sound separately because the v118 blockout is silent.
3. Match the approved duration to a supported whole-second setting. Meta's planning guidance favors roughly ten seconds or less per previs segment and about three seconds or more per shot. Fast cuts may vanish. Flag conflicts rather than silently retiming or splitting an approved unit.

~~~text
S20–S21 | Follow {{ref 1}} for the camera path, blocking and cut timing. The blue proxy is Mei from {{ref 2}}, facing the entrance. The amber proxy is Jun from {{ref 3}}, facing Mei. The long gray block is the counter in {{ref 4}}. Render the finished shop and people, not the proxy shapes or colors.
S20 | 0–4 s | Track Mei on the staff side of the counter. Jun stays on the customer side.
S21 | 4–8 s | Cut with the reference to Jun's view of Mei. She stops at the register and meets his gaze. Her footsteps stop; the fan continues. No speech or music.
~~~

## 8. Extend a clip through `previous_video`

Use the actual accepted predecessor, not a filename or a convenient last image. Send the whole clip when possible. If the input budget requires trimming, propose trimming from the beginning of a copy, preserving the end. Keep the same dimensions, reattach recurring identity and voice references, and refer to the source as **the previous video**, never as `@Video1`. Do not also attach its last frame for a seamless join.

- **Continuous action:** `Continue seamlessly from the previous video. S22 | 0–5 s | The half-open door keeps moving at the same speed. Follow Mei through the gap. The fan grows quieter behind her as the camera enters the corridor.`
- **Intentional cut:** `Hard cut to the corridor outside the shop. S23 | 0–5 s | From the opposite end of the corridor, hold as the same door opens toward camera. The fan becomes audible through the widening gap.`

Use one opening, not both. The returned clip contains only new footage. Count only the new duration. Review the join with the preceding tail for movement, room tone, exposure and repeated dialogue. A last-frame start without `previous_video` is a different, weaker continuity strategy; label it and obtain approval before switching.

## 9. Plan a sequence or repair an ending

Keep a small continuity record outside the prompt: approved unit and shot IDs, attached versions, screen direction, last pose, prop ownership, lighting, last spoken word, sound crossing the cut and next opening. Carry forward only what matters visually or audibly.

- **Connected scene:** extend when continuous motion or sound matters. For independent angles, reuse the character, location and voice references and specify the new view. Avoid needless chains of extensions; compare later clips to the approved originals for color and voice drift.
- **Fast storyboard:** pair each original shot ID with its opening image, explicit cut, one readable action and exit state. Describe the last hold separately. Do not treat quick image-led cuts and slow blockout-guided shots as interchangeable.
- **Bad ending, good opening:** identify the last clean beat, preserve the accepted prefix and propose a new tail. Example: for a 12-second unit with a clean cut at 7 seconds, use the first 7 seconds as context and request 5 new seconds, not 12. Verify both input and output minimums. Keep the original candidate and compare the joined repair before adoption.

## 10. Diagnose the result before changing the prompt

| Symptom | Check first | Smallest useful correction |
|---|---|---|
| Two copies of one actor | Sheet interpreted as a layout | Bind the panels to one name and describe one complete person |
| Wrong face or outfit after a cut | Keyframe conflicts with the character sheet | Correct the conflicting reference; reuse the approved identity |
| Unwanted cut or missing shot | Competing camera instructions or too little time | Specify continuous motion or name the cut and incoming framing; flag timing conflicts |
| Speaker swap or repeated words | Duplicate dialogue, wrong tag or appended text node | Bind time, speaker, sample and line once; disconnect review text before submission |
| Right voice, wrong accent | Sample variety and pronunciation | Verify the spoken language and sample; keep the approved words intact |
| Listener mouths the VO | Audio source ambiguous on a reaction shot | Identify the off-screen speaker and the listener's visible action |
| Prop jumps hands or resets | Previous exit and next opening disagree | State the hand, orientation and current state on both sides of the cut |
| Unreadable sign | Missing copy, short hold or fast camera | Quote the inscription, place it on a surface and allow a readable hold |
| Blockout colors leak into the scene | Appearance and motion roles overlap | Assign proxy colors by name and use separate finished references |
| Edit looks unchanged or adds footage | Too many preservation clauses or wrong input role | Lead with the change and use an ordinary video reference |
| Continuation repeats the ending | Prompt retells the previous action | Describe only new motion and remove the redundant last-frame image |
| Unwanted speech or score | Negative instruction contradicts sound cues | Name the required ambience and exclude only the unwanted sound |

**Before submission:** compare the final resolved prompt, media order, shot IDs, timing, approved dialogue and node settings to the plan. No example placeholders, duplicate translations, review notes or invented attachments. Return to the preparation gate.

**After generation:** inspect the actual video and listen separately for voice identity, regional pronunciation, exact words, timing, lip sync and continuity. Record timestamps and evidence. If playback or audio is unavailable, mark those checks pending user review. A successful job is not an accepted take.

Further examples: [Meta's multi-shot character cookbook](https://dev.meta.ai/docs/cookbook/keep-characters-on-model) and [single-image product workflow](https://dev.meta.ai/docs/cookbook/single-image-product-ad).
