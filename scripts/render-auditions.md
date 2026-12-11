# Audition renderer

## Offline vocal duet

`probe-vocal-duet.py` runs a pinned **third-party** MedleyVox re-training on one total-vocal stem. This is a local research tool, not an upload option or a singer classifier. Obtain `multi_singing_librispeech_138/{vocals.json,vocals.pth}` from the [fixed model snapshot](https://huggingface.co/Cyru5/MedleyVox/tree/5c9e4e0d909e5a006c992b3422901ed416f4e57f); keep the card and upstream notices. Supply an isolated research Python, not a new Torch install in Coro's main venv. Tested on CPU with Python 3.11, torch 2.5.1, asteroid 0.7.0, asteroid-filterbanks 0.4.0, pyloudnorm 0.1.1, librosa 0.10.2.post1, soxr 1.1.0 and soundfile 0.13.1. Neither command fetches models. Use new private output directories and the usual shared analysis lock.

```sh
.venv/bin/python -m server.analysis_lock -- "$DUET_PYTHON" scripts/probe-vocal-duet.py \
  "$JOB/stem-vocals.wav" "$DUET_WEIGHTS" "$NEW_BRANCHES" --expected-sha "$VOCAL_SHA256"
.venv/bin/python -m server.analysis_lock -- .venv/bin/python scripts/score-vocal-duet.py \
  "$JOB" "$NEW_BRANCHES" "$NEW_SCORES"
```

The probe folds channels to mono, resamples once to 24 kHz, uses one full pass and preserves relative branch levels. It verifies both checkpoint files before deserialization (`weights_only=True`, strict EMA state), writes two float WAVs in the network's original order and records source/output hashes and native sample bounds. `--start` / `--end` are for **independent** context checks, never automatic chunk stitching. Both outputs may contain the same singer, a backing layer, artefacts, or no usable line. Do not normalize a faint layer to match its partner when judging ownership.

The scoring command accepts only both complete branches of the exact original `stem-vocals.wav` for a finished formal GAME upload. It checks the formal five ONNX fingerprints, key/clock, each branch's file hash, frame count and source binding, then independently runs GAME Medium (8), FCPE and the same text-free notation code as the workbench. `result.json` is a detached score pair with measured and written timing, not a `.coro` project or a KARA2 `branchScoreReview`. Never import it as a verified lead or use its lane order as truth.

To compare those staves in the normal workbench, start with a local `.coro` export of the matching unmodified source score (saved listener decisions and an existing arrangement are allowed). Generate a **new file**, never edit the original job or bundle:

```sh
.venv/bin/python scripts/package-vocal-duet.py "$BASE_CORO" "$JOB" "$NEW_BRANCHES" "$NEW_SCORES" "$NEW_CORO"
```

The compiler rechecks the raw model and contour files, reconstructs each written line, verifies the base bundle's source anchors, original assets and notes, and includes the exact upload, decoded original and both model-input WAVs. The SHA-256 printed is for the new bundle, not the source recording. Import it normally, or open a verified local audition link with `doc=source&voices=FIRST-LAST`. Choose the source pair in the branch-score review; only an explicit per-phrase confirmation can change a **subsequent** Solo. The system does not listen on the user's behalf. Local audio and per-note results stay out of the public repository.

**音频主线归属。** `pop-audition.mjs` 默认不把强伴唱证据或听者明确否决的识别音分配给新 Solo。`--include-unverified` 只允许试听模型存疑的音；不能绕过听者否决。自动留空不证明原曲在那里没有人唱。旧工程不推断新标签；原谱、录音与已锁定的编配段落保留。工作台可在原谱「主旋律疑句 → 这一段跟错了声音？」记录原谱小节范围，再重新生成。工程有实测起音曲线时，还可用「试听起音滑音」单独比较 A/B；不是默认装饰符或已验收的新音序。

## 只验主唱：同一原曲片段与两份 Solo

冻结 `FREEZE.json` 和另一目录的私有盲标映射，再运行实验；不要把映射放入展示页。`scripts/lead-input-candidate.py {replay-a,run-b,verify-b}` 接受 `--freeze FILE --expected-freeze-sha SHA --jobs DATA --song ID`：A 从已保存的原始事件重放，B 才对该作业的分离主唱重新运行 GAME + FCPE。A 的原始工程不覆盖。两臂各在新的目录放置 `arrangement.json`，只包含一个真正的主唱声部；音色、音量、原谱小节长度和节拍时钟必须一致。

```sh
python3 scripts/solo-phrase-listen.py prepare FREEZE.json DATA RENDERS
node scripts/render-auditions.mjs --solo-only RENDERS/song-one/A RENDERS/song-one/B RENDERS/song-two/A RENDERS/song-two/B
python3 scripts/solo-phrase-listen.py FREEZE.json PRIVATE/reveal.json DATA RENDERS OUTPUT/listen
python3 scripts/score-solo-phrase-votes.py FREEZE.json PRIVATE/reveal.json exported-votes.json
```

格式：`FREEZE.json` 指定 `protocol: solo-input-ab-1`、`mappingSha256` 和 `songs`。每首含 `jobId`、`baselineSha256`（作业内文件名→SHA-256）、四个 `windows`。窗口记录 `id, first, last, startBeat, endBeat, scoreStart, scoreEnd, originalStart, originalEnd`；小节 1 起算、拍从 0 起算，秒范围左闭右开。该实验固定恒速，原曲秒 = 谱面秒 + `originalAudio.offsetSeconds`。私有映射是每个窗口 ID 对应 `{"X":"A","Y":"B"}` 或其反向。先冻结再读取候选；窗口应互不重叠，另保留低风险对照和随机段。导出的投票以 freeze 的哈希绑定本次八段，不会自动改谱或触发采用。商业录音、实验工程、投票、私有输出与揭盲映射均不上传 Git。

## 从一首歌做一份可分声部试听的草稿

用本机正式工作台导入自己的音频，选择「多声部总谱」。保存**已完成**的 `/api/jobs/<id>` JSON；不要把旧阿卡贝拉编配当作源谱。有可用的原谱时，也可直接传入 MIDI、MusicXML 或源工程 JSON。

```sh
node scripts/pop-audition.mjs my-source.json output/my-draft
node scripts/render-auditions.mjs output/my-draft
```

第一步走工作台相同的 `recommendDraft` / `generateRecommendedVersion`，固定五人 Solo + SATB、无 VP、不移调、不截前后段，检查 Solo 和小节边界、导出经语义校验的 MusicXML 和不含母带的便携工程。默认按源谱推荐；如果要**明确试律动版**，在第一条命令末加 `--groove`（要求源谱中有低音声部及和弦），可加 `--lead=声部ID` 指定已确认的主旋律。音频来源仍标为音频，不会伪装成已校订的书面谱。每次使用新目录，绝不覆盖前版。第二步输出 `solo.m4a`、`s.m4a`、`a.m4a`、`t.m4a`、`b.m4a` 和 `mix.m4a`。先听 Solo 检查转写，再听低音或一个内声部，最后才放回合唱。合唱音色是无词采样，不能用来检验歌词咬字。

**此次试编的输入边界。** NewJeans《Attention》和 Ariana Grande《bye》用本地完整录音从正式入口重新转写，以 GAME Medium（8 步）取主唱、YourMT3+ 及声源复核取伴奏，试验律动版。《Attention》源谱的低音轨只有少量起音：生成的低音补了和弦，不能说它还原了原录音的贝斯。《7 rings》没有本机原唱，采用 Ryan 的 [TheoryTab](https://www.hooktheory.com/theorytab/view/ariana-grande/7-rings) 公开标注，从 [Sheet Sage 数据集](https://github.com/chrisdonahue/sheetsage#hooktheory-dataset) 取条目 `d_gwEvyboGV`。该条目只覆盖视频 14.41–28.07 秒、8 个 6/4 小节。按示例八度读取音高、保留转位，按两个对齐点换算速度，不推断整首或添加歌词。数据集发布者为 Chris Donahue 等，标注按 [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/)；不意味着歌曲获准公开发行。下载数据后的复现命令：

```sh
python3 scripts/hooktheory-excerpt.py Hooktheory.json.gz d_gwEvyboGV output/seven-source.json
node scripts/pop-audition.mjs output/seven-source.json output/seven-draft --lead=lead
node scripts/render-auditions.mjs output/seven-draft
```

原始 `Hooktheory.json.gz` 的 SHA-256 为 `917b7cd58f5f4e07d6c36acf7bfad958c99ee05472dab3555399141094698e0c`。公开仓库只保存复现工具和输入说明，不包含商业原唱、个人工程、音符标注、成谱或试听音频。

读这份选段时发现了一个可复现的通用错误：原先不移调也会将不在大调调号表里的和弦根音（如 G#）改写为 C，连带影响按和弦名编写的低音。当前版本在不移调时保留原拼写；移调时按根音和斜线低音的实际音级分别计算。回归覆盖升号、降号、升 B、带转位与扩展音的符号。修订后的选段 11 个和弦与来源逐一相同，主唱未改。

## Render an existing arrangement

```sh
node scripts/render-auditions.mjs /absolute/path/to/arrangement-directory
```

The directory must contain a validated `ScoreProject` named `arrangement.json`, with a lead and four SATB parts using the official `choir_aahs` bank. The renderer writes a full mix, one M4A per singer, and `audio.json`. Primary stems are named `solo`, `s`, `a`, `t`, and `b`. A split singer adds `s2`, `a2`, `t2`, or `b2`. A source-derived `voice-vp` part uses Coro's local vocal percussion synthesizer and adds `vp.m4a`. The soundbank and percussion implementation are fingerprinted for cache verification.

## Runtime assumptions

`--source-kit DIRECTORY` reads the original instrument score from `score.json` in that directory and renders fresh `mix.m4a` and `drums.m4a` files. The isolated stem includes every unpitched percussion part on the original timeline. This mode records the soundbanks actually used and skips the choir cache. Use a new output directory per comparison.

Use the repository's supported Node version and installed dependencies, including `@playwright/test`. `ffmpeg` and `ffprobe` must be on `PATH`. A system Chrome installation is selected through Playwright's `chrome` channel; `AUDITION_BROWSER_EXECUTABLE` may specify another compatible installed Chromium executable. The script never downloads a browser.

The repository's development server must already be running at `http://127.0.0.1:5173`, with its provisioned local soundfonts. `AUDITION_ORIGIN` may override only a loopback HTTP origin using `127.0.0.1`, `localhost`, or `::1`; remote destinations, HTTPS, credentials, and URL paths are rejected. Soundfonts and media are runtime inputs, not bundled into this script. The CLI imports the official `renderProjectAudioBuffer` sampler directly; it does not patch application source or use a user browser profile.

Before launch, the caller must inspect existing browsers and native memory pressure/swap when required by its operating environment. The CLI always serializes rendering and reports disk/free-memory information. Set `AUDITION_PREFLIGHT_SCRIPT` to a JSON-producing Python resource check and optionally `AUDITION_PREFLIGHT_PYTHON` to its interpreter; it runs immediately before the task-owned browser launches.

The offscreen page and PCM receiver share a short-lived HTTP server bound only to `127.0.0.1`. Four-second binary PCM requests use a random capability path and encoder backpressure. One complete-score buffer is held at a time, so memory scales with the longest score, not the number of songs. Each isolated file renders the full timeline once, preserving held notes without chunk re-attacks. A single transient FLAC is removed after final AAC validation. The browser and receiver close after the queue finishes.

## Loudness and verification

Every file independently targets -23 LUFS. Linear gain is used when true-peak headroom permits; a two-pass `loudnorm` fallback handles peak-limited material at -2 dBTP. Final files must measure within 0.25 LU and at or below -1.5 dBTP after AAC encoding. Every output is fully decoded by `ebur128=peak=true`, probed for complete duration, and SHA256 hashed. The manifest records PCM frame count, raw PCM hash, sampler/performance/dynamics fingerprint, choir soundbank hash, codec, runtime, and measured results. Independently normalized stems represent isolated auditions; the full mix retains the arrangement's relative mixer balance.

Multiple directory arguments render sequentially in one context. `--cache-root=DIR` searches a prior output tree for matching rendering signatures and verified audio hashes; identical audio is hardlinked when possible. Signatures include sounding notes, timing, dynamics, articulation, pedals, instrument, volume, pan, sampler code, and bank hash. IDs, lyric text, and provenance fields do not affect the sampler and are excluded.

`--watch DIR` discovers new arrangement directories, ignoring hidden staging directories. `--exclude=DIR_NAME` excludes an input. A `.audio-stop` file in a watched root finishes the current directory and closes the browser. Completed inputs are skipped only when arrangement, rendering fingerprint, soundbank, and every output hash still match. `--verify-buffer` compares the direct-buffer API with the WAV wrapper on the first supplied fixture; use a small synthetic fixture because it performs two extra complete renders.

`AUDITION_COMPATIBLE_RENDERER_SHA256` accepts comma-separated prior sampler hashes only when the caller has separately verified an algorithm-preserving refactor. This imports prior validated manifests while retaining their original renderer provenance and adding a compatibility receipt. It must not be used to conceal a sounding change.
## Guided Vocal Pitch Probe

This offline diagnostic asks a narrower question than transcription: given a separately performed, known guide voice, can the same part be *located in the current mixture*? It does not infer a foreground singer from an unlabelled mix. It is not part of `npm start` or the upload path. The source-identified benchmark and the rejected wrong-voice gate are described in [the pipeline](../docs/PIPELINE.md#2026-12-11--外部四重唱指定声部与书面倚音分开验收).

```sh
.venv/bin/python scripts/probe-guided-vocal-f0.py \
  --mixture local/room-multif0.npz --guide local/guide-fcpe.npz \
  --clocks local/corresponding-bars.json --output local/voice-probe.json
```

- Mixture NPZ: `salience` (frequency bins × frames, 0–1), `freqs` (positive Hz), `times` (seconds from start of clip). The study used the Late/Deep Cuesta model. Guide NPZ: Coro FCPE `f0`, `activation`, `time` from a **different take** of the designated voice, never the reference microphone of the test performance.
- Clock JSON: `mixtureOrigin` and `guideOrigin` locate each clip's time zero in its own recording; `mixtureBars` and `guideBars` contain corresponding bar lines in absolute seconds. For example `{"mixtureOrigin":0,"guideOrigin":0,"mixtureBars":[12,14,16],"guideBars":[8,10.1,12.3]}`. Include the ending line, use a bounded excerpt, and align bars independently from the target pitch. The probe does not estimate bar correspondence.
- The output contains 20 ms times, the mixture peaks, its unconditioned strongest pitch, guide pitch, and selected mixture pitch. `null` means no pitch could be reported, **not a written rest**. The guide cannot invent a missing peak. Files stay on the machine; an existing output is not overwritten. No annotations, audio files or noncommercial weights ship in this tool.

## VocalSet Trill Probe

`scripts/probe-vocal-trill.py` is an offline experiment, not an upload stage. A is the frozen two-pitch alternation rule. B trains a 300-tree forest on local pitch, relative energy and brightness modulation; no singer ID, file name, register, or duration is used as a feature. Held predictions are immutable. Use Python 3.11 with NumPy, SciPy, soundfile and scikit-learn (evaluated with 1.9.1). Do not load external pickles. `fit` retrains from verified local data and saves predictions, not weights.

Prepared data come from [VocalSet](https://doi.org/10.5281/zenodo.1442513) by Wilkins, Seetharaman, Wahl and Pardo (CC BY 4.0), [pinned mirror](https://huggingface.co/datasets/Bill13579/vocalset-mirror/tree/00fa241c9c941d8f6b1c5e640a1111e0e67a3815). Stage local audio and the corresponding 10 ms FCPE contour from `server/quality_runner.py::extract_f0`; never use manual F0 as input. `selection.json` has `revision` and `rows` with `row`, opaque 16-hex `code`, `singer`, `category`, `positive`, and `split` (`train` or `confirm`). `audio-receipt.json` is a list with one entry per row: `code`, `row`, original file `fileSha256`, decoded mono `pcmSha256`, `rate`, `frames` (hash convention in the script). Keep WAVs in `audio/<code>.wav` and archives with `time`, `f0`, `activation` in `contours/<code>.npz`.

```bash
python -m server.analysis_lock -- python scripts/probe-vocal-trill.py fit LOCAL_DATA NEW_OUTPUT
python scripts/probe-vocal-trill.py score LOCAL_DATA NEW_OUTPUT --expected-sha256 HASH_FROM_FIT
```

This run used vowels a/i/u. Singers F1,F2,F3,F5,F6,F7,M1–M6 were the training pool; F4,F8,F9,M7–M11 were held out. The positive label is `long-trill`; negatives are `long-straight`, `long-trillo`, `long-messa`, `arpeggios-vibrato`, `scales-vibrato`, `arpeggios-straight`, `scales-straight`, `arpeggios-lip_trill`. Missing sample slots are not replaced. Recording-level labels are not timestamps or written ornament truth: this probe cannot authorize inserting a trill into a score. See [the actual results and rejected gate](../docs/PIPELINE.md#技法与谱面分开验证两音交替揉音同音重复).
## Relay pickups

Offline only: can an explicitly known solo pickup tell us which anonymous output to follow for the rest of **that phrase**? Supply the same mono mix and its complete sample-synchronous anonymous outputs, plus a JSON array of non-overlapping `[startSeconds, endSeconds]` pickups, each 1.5 seconds long. Do not infer a clean pickup from the quieter track. No provided cue means no selection.

```sh
.venv/bin/python scripts/probe-relay-pickup.py --mix mix.wav --x branch-x.wav --y branch-y.wav --cues pickups.json --out new-results.json
```

Each half-second block may support one branch or neither; disagreement, silence and indistinguishable copies abstain. Picks reset for every new phrase. The test over known clean pickups still followed the other singer during some overlaps; a pickup match is **not** a foreground label for the later mixture. The script does not rewrite projects, name singers or run on uploads. Keep evaluation stems and annotations out of its inputs.
