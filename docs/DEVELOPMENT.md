# Development map

## 两台电脑怎样核对编配

在两台电脑上各自配置 Node、Python 和模型。不要共用 `data/`。执行 `npm run doctor`，再用 `npm start` 启动。另开终端，在同目录执行 `npm run check:arrangement -- --live`。

- 每台先验证浏览器实际访问的前端、代理后的后端、Git 提交和人声音色。若本机使用另一个目录的旧服务，请在任务结束后处理，检查脚本本身不会停服务。
- 两边比较 `revision`、`frontend`、`backend`、`voice`、`live` 和 `score`。公开自检用 Blue Hour 和两位主唱、两位女高、两位女低、男高、低音、VP 各一位的阵容。人数给的是上限，谱行按音乐需要拆分。脚本不会读取个人歌单或修改工程。
- 没有模型时运行 `npm run check:arrangement` 只核对代码、音色和出谱。在线检查报告引擎声明的型号、步数、就绪状态和可选能力。它没有执行推理或核验每个模型文件，不能据此认定音频转录相同。
- 在本机已有独立原谱 JSON 时可加 `--source <文件>`。它走「重新写伴唱」的推荐路径，不接收已编配工程作为输入。乐谱指纹保留连线、歌词、念白、音符、速度、和弦、段落映射及声部混音，忽略每次复制时生成的音符编号。请勿上传私有输入、输出或指纹。

### 从一份新录音重做

1. 在空的本机工程中导入原唱，有本机确认版时点「从录音重新分析」。确认默认的「阿卡贝拉编配底稿」、完整歌曲和自动速度，保留空白歌词输入，点「生成编配底稿」。「改为多声部总谱」切到乐器转谱。不要载入已有编配、对应谱或个人修订。保存原始任务和编配前的原谱 JSON。
2. 点击「生成阿卡贝拉」。新录音先看本曲推荐的「谁来唱」，确认「按录音底稿试编」，直接生成。上一次的人数可以选用，不自动覆盖新歌。旧工程保留原来的设定。先导出第一稿，之后才打开参考版。对听时另核对底栏「背景音色」：钢琴只代唱有音高的伴唱，原音色使用各声部采样。
3. 对原谱运行 `npm run check:arrangement -- --live --source <路径>`。新录音的 `writing` 应为 `ensemble-2`。检查 `vocals.evidence` 是否有独立人声分析版本。没有证据和有证据但没有可用叠唱是不同情况。计数不代表识别正确率。
   - 两次独立导入同一录音，任务编号不同，原谱文件的字节摘要 `input` 也会不同。先核对录音和设置，再依次比原谱内容 `sourceScore`、有效人声线及录音拍位 `vocals.observations`、编配结果 `score`。这些值用于定位差异，不能证明录音中所有声音都已识别。
   - 要复核工作台，在上述命令后加 `--verify-export <阿卡贝拉工程.json>`。检查程序先生成自己的结果，再读工作台导出的单份阿卡贝拉 JSON。编配方式、写法、声部角色或乐谱不一致时 `exportMatches` 为假，进程以非零状态退出。两边应使用同一编制和设置。
   - 有录音底稿时，命令默认走本曲推荐。出同人数、带口鼓的替代版用 `--with-vp`；不支持换位的阵容会明确报错。保留原始全长用 `--full-length`。指定旧阵容用 `--ensemble '{"Solo":2,"S":2,"A":2,"T":1,"B":1,"VP":1}'`。独立男中音写 `"Bar":1`，不占男低或男高人数。只按人数核对时仍须检查实际生成的谱行、人数与空部提示。
   - 复现旧自动九人稿要同时选旧编制和对应的长度。每次换歌先确认没有沿用前一首的设置，再核对换编制、全长与短版的原小节映射。核验 `tests/recordingChoir.test.ts`、`tests/recordingIntro.test.ts` 与 `tests/e2e/independent-vocal-draft.spec.ts`。
4. `countervoice` 表示另一位领唱的垫音或应答。若单线转写跟了应答，`vocals.heldLeads` 记录复核后有依据的独立主旋律候选，成谱中由 `recorded-lead` 主唱，原句记为 `lead-response` 并轻唱。`recorded-harmony` 是分部采用的录音材料。音节可能是占位元音。`upper-answer` 与 `inner-pulse` 是新写的女高回应和女低切分。旧底稿不会从成品或别的工程回填证据。切换到旧写法后要重走「编配底稿」才能检验全流程。
5. `vocals.registerPairs` 只计当前有效的八度垫音证据。两地结果不同时，在各自的本地任务内核对 `quality-evidence.json` 的 `foregroundPath.stereoRegisters`，先看候选数、声部和原声时段，再看哪些主唱音确实换过音区。人数、音域、相邻唱句或锁段都可能使一个候选不被采用。
6. `vocals.sharedLeads` 是 `heldLeads` 的子集。即使分离器把两个人送进同一条伴唱轨，仍可在长音上交叉检查原声、总人声和该轨。需要独立的调音、泛音和空间位置证据，并检查单人亮元音与乐器串音。高声和低声都可能是主唱。分轨名、音高和成品中相隔八度的时长均不能单独定角色。听校时先听原声，再听两位领唱。齐唱、居中混音或信号模糊时可能漏判。

7. 单人 VP 缺少低鼓时，先查打击乐源轨。在本机任务 `quality` 的 `drumProposalVersion` 核对是否使用 `drum-stem-attacks-2`。鼓皮与低频同时起音时，检查低频是否留在鼓皮声之后再衰减。只有原鼓轨中反复出现的这类起音才会参与选择。和其他鼓点竞争同一口气时，VP 仍然只记一次发音。

8. 主唱分轨和总人声都能听到短促喊声，音符识别却留下空白时，核对 `foregroundPath.spokenCalls`。两路音高轨迹、连续移动的基频与泛音、独立的起止和谱面空位都要成立。原始任一路已报音、存在稳定落音或与前后音相连时，不补字头。候选暂按节奏念白播放，存下的 MIDI 只供听校时切回唱音。念白会占用歌手和呼吸间隔，可能改变分句。检查前后乐句时请同时对照原唱、领唱与混音。

9. 如果原唱里已经听见主唱、分离的主唱轨却在稍后才有声音，检查 `foregroundPath.stereoRegisters.entrances`。同一长音在总人声和伴唱里同时起音，仅能用来提出候选。另需在原声和总人声中核对主声从字头起的连续性与双声独立性。主声和垫音各自按有依据的时间进入。比较 `beforeSourceSeconds` 与 `sourceSeconds`，并回听开头，留意伴唱本来先进入的情况。

10. 两位领唱接唱时，总旋律可以一直没有空拍。分部以实际交接分句。先保留从录音找出的分部，再检查 S2 有没有空间在两条长元音下随和弦换音，A2 能否在低音和鼓的切分上接一句。分听主线与垫音，检查高声有没有被新写的内声部盖住。新的字头、换气、音域、已占用的声部和不连贯的和弦都可能让这一句留空。可用 `npx vitest run tests/sectionHandoffs.test.ts` 检查接唱、复合拍与留空条件。

11. 听到一个字被唱成两个字时，先核对 `foregroundPath.vowelTurns` 和 `leadEventAnchors`。录音识别在同一元音内测得两个稳定音高时，第二个编号是前一个加 `-turn`。保留两枚音符及其连线；抒情编配换编号时，原事件记在 `sourceRef`。两端时钟相接、音高与来源匹配、同一主唱无换字时，流行人声采样只起一次音，在第二个谱面时点到达新音高。普通圆滑线、歌词和手改音仍按原写法，谱面、MIDI 与单独的起音听校不合并。回归：`tests/vowelTurns.test.ts`。

### 检查算法是否真的学到了经验

1. 分开评两种输入。只给人声听校稿时，已有回答句是输入证据，缺失的和弦、低音和 VP 是编配假设。只给录音时，新建分析任务，不加载已采用工程或人工歌词。保留原始识别和待核对的归属，记录暂缓写入的音。
2. 固定代码、音色、编制和推荐选项。两边独立生成并冻结结果后，才读人工参考。保留原拍位，按原小节映射对齐，缺失段落明确标出。试听用统一的整曲增益，保护乐句内的强弱。
3. 对一个新问题先做与曲名无关的反例，再把规则接入工作台、重编与导出。验证不同拍号、不同音域、没有同类证据时的行为以及锁段保护。熟歌适合回归。陌生曲一次生成、真人盲听与试唱决定是否值得推广。

### 冻结后核对人声编配

两份本机 `.coro` 都须含同一原录音、原谱和编配谱。先封存自动导出，再运行下列离线评估。只读这两份包，不连服务。报告含私有文件摘要，请留在本机。

```sh
.venv/bin/python scripts/ensemble_agreement.py --reference work/reference.coro --candidate work/candidate.coro --require .93 .85 .85 > work/agreement.json
```

三个门槛依次为主旋律逐音 F1、按 SATB 分部的唱响时长召回率、VP 鼓种和起音 F1。省略 `--require` 就只出报告。未过线或指标无定义返回 1，无法比较返回 2。比较使用各自保存的录音偏移和小节映射。仅支持速度固定、未移调、声部标签一致的谱（S1、S2、A、T、B 等）。有缺段就保留错失和多出的音。映射不明、音符跨剪切或连线分拆时停下核对。

- 主旋律要求参考原谱里每个有音高的主唱音符都原样保留在参考编配中，用编号、起止时间和音高校验。候选按实际分工跨领唱取主线，排除应答、对唱和前奏呼唤。另报原谱和两位领唱合计。逐音使用 mir_eval 一对一匹配，起音容差 50 ms、音高容差 50 音分，不折叠八度。收音另算，容差取 50 ms 与参考音长 20% 的较大者。念白只参与节奏比较。
- 分部覆盖按 10 ms 帧分别数每部每个音高的人数，取两边人数较小值求和，再除以参考总量。另报混在一起、分部和指定到每人的逐音结果，不能用换人补齐指定歌手的分数。VP 另报仅起音，方便区分错拍和鼓种差异。

这些指标衡量与一份参考谱的接近度。前奏写法、换气和听感仍要复听。合成谱回归检查见 `tests/test_ensemble_agreement.py`。

### 从录音复核同音、八度和接唱

只导入原唱时，先看本次任务 `quality-evidence.json` 的 `foregroundPath`。确认 `manualNoteEdits` 为 0、`referenceNotesUsed` 为 false，并核对录音哈希。区分三类决定。

- `sungPhrasing.moves` 保留同音收尾前的音符和时钟。连续音高、两条分轨的上方泛音持续减弱且没有新字头，才允许把元音变化并回同一个音。独立短音在 `syllables.detachedVowels` 记录各自的频谱证据。
- `stereoRegisters.shortReplies` 比对原唱与人声的高低两组泛音。复用同一段录音时，整句只估计一个采样偏移，再按当前每个元音复查。不同演唱、明亮的单声和证据不足的八度都保留原判断。`unisonAttacks` 另记分轨听到的同音字头，伴唱只提供拍位证据。
- `stereoRegisters.pickups` 保留长音下的另一条人声及原时钟。它是识别候选，是否能在现有编制中独立唱出还要看分工。没有同时发声的证据就不延长主唱。

复核时分开报告起音、音名加起音和实际八度。需注明比对范围和容差。参考稿与录音有不同唱法时，回放原声和两条分轨，保留不确定处供人工判断。不同输入方式分别冻结和评测。

### 保留演唱，省略片尾旁白

录音底稿保留念白和可恢复的音高。编配器只对末尾连续多小节的自动转写念白检查 `narrationBoundary`。它要求歌声已经结束、留出换气，并且原本在演奏的低音和鼓都停下来。带律动的说唱、中途报数、零散回应、另一个歌手的接唱、手改或锁定内容都要保护。证据不足时保留全曲。

推荐版把最后保留的原曲小节存为 `omitNarrationAfter`。在原始时钟上写完各声部，再检查边界、锁段和主唱，最后合成小节映射。可在编配窗口单独关闭「略去片尾旁白」，不影响前奏选择。旧工程没有此选项时沿用原长。`scripts/arrangement-check.mjs --full-length` 同时取消前奏和尾声裁切。

### 单独核对原谱的主唱

如果有另一份同曲原谱，可以单独做一版对照。工作台只导入录音时不会调用这一步。请分别准备单主唱录音底稿和由 PDF、MusicXML 或 MIDI 导入的原谱，两者都是未经编配的 `ScoreProject` JSON。`--part` 填原谱的人声谱表 ID。先确认这个谱表的上声部确实是主唱。

```sh
node scripts/recording-guide.mjs --recording work/recording.json --score work/sheet.json \
  --part "$VOICE_PART_ID" --out work/guided.json
node scripts/arrangement-check.mjs --source work/guided.json
```

工具只尝试整小节偏移和统一的八度调整。它核对起音、音名和各段匹配情况，再将原谱上声部写到新的底稿，保留范围外的歌声和原录音的伴奏证据。反复段无法区分、会截断长音或覆盖念白、检测到手改时会停止。输出路径必须是新文件。保存命令输出中的来源摘要和对齐记录。

底稿会标明「原谱辅助」，核验报告中有 `scoreGuided: true`。这份结果不计入纯录音评测。若校准稿也来自这份原谱，两者吻合只能验证转换和对齐。

### 不同编制、同一录音的排练骨架

编制、编曲或删节不同时，在本机分别导出两份**编配谱** JSON。预先核对录音来源，固定校准谱与原音的映射，例如 `[[0,16,1,9],[16,32,13,21]]`（校准谱前 16 个四分拍对应原唱 1–9 秒，略去 4 秒后继续）。每段按整小节切，区间左闭右开。候选读自身 originalAudio 和 measureMap；缺段照扣，不搜最优偏移、速度、移调或子区间。映射之外（如另写的渐慢尾奏）不参与；同时看 mappedSeconds、duration 和 referenceBars。

`.venv/bin/python -m scripts.arrangement_similarity --reference work/reference.json --candidate work/candidate.json --map work/map.json`

带删节的录音编配解除连续音频同步。对这类首稿，另传同一任务保存的未剪底稿；脚本核对任务、速度、拍号与原小节范围，只在内存里给评测副本附时钟。跳过的小节不压缩原录音时间，切口前后分别投影，不制造新起音。下例检查当前逐曲门槛：

`.venv/bin/python -m scripts.arrangement_similarity --reference work/reference.json --candidate work/first.json --source work/source.json --map work/map.json --target 0.935`

`choir-structure-1` 把四个层面的 F1 等权平均。旧字段 `passed` 固定为历史门槛 0.85；另给 `--target` 时看 `meetsTarget`，每首独立比较未取整分值，未达标会保留报告并返回退出码 1。核对输出中的输入摘要，旧稿和新稿须用同一份参考与映射。F1 为两倍命中数除以两边总数；双方都没写不加分，整项无定义不判达标。

1. 合并主唱，看音名且起音相差不超过 1/4 个四分拍，按相同音名在段内一对一匹配。不含独立回答、呼唤和念白。
2. 每半小节实际唱出的和声（含低音）各音名覆盖至少 1/4 拍，按所在半小节和音名匹配；同音叠唱只算一次。inner 另看去掉低音后的结果。
3. 每半小节首个四分拍中响得最久的低音音名，平手取最早者。
4. 主唱起音与伴奏脉冲各占一半，同一起音容差。校准谱有 VP 时核对底鼓和军鼓两组，缺 VP 时核对 Bass 起音。vp 另报全鼓种。

这是跨编制的音乐内容对照，不代表逐音转谱、歌手分工或听感通过。detail 另列合并同职能声部后的严格原音高起音（50 ms）、带收音、仅起音、每 10 ms 一次的实际音名和绝对音高集合。严格核对同编制的每把椅子仍用上一个工具。

### 单独核对主唱音高和八度

在同一命令加 `--lead-target 0.95` 可单独验收主唱。先固定参考谱和录音区间，保存输入摘要。候选只读冻结的编配和对应音频底稿，参考谱只用于评分。

* `leadAudit.asWritten` 按参考谱写出的 MIDI 音高逐音核对，八度必须一致。每个起音只能匹配一次，起拍容差为四分音符的四分之一。跨小节连音只算第一个起音。
* `leadAudit.exact` 默认与上项相同。只有提前确认整轨存在记谱八度差时，才用 `--reference-lead-octaves -1` 或 `1` 声明一次全局修正。报告保留原值和修正值，不搜索移调量，不对乐句单独折叠八度。`exact50ms` 同时给出收紧到 50 毫秒的结果。
* `leadAudit.ordered` 还要求单条主旋律保持先后顺序。同一个时间窗里，两个短音前后颠倒时最多匹配一个。两边各自都只能用一个起音一次，跨剪接点不能借用相邻段的音。存在多条主唱或同时起音时，报告把这一项留空，避免按轨道排列强分先后。
* `leadAudit.targetMetric` 指明这次采用的指标。单条旋律用 `ordered`，多条旋律或同时起音用 `exact`。`leadAudit.meetsTarget` 按对应的未取整 F1 判断。与 `--target` 同时使用时，两项都要过。结构分、仅起拍、音名一致率都不能替代主唱音高与八度。参考谱本身可能做了取舍，需要回到录音核对。

## 看谱听评

独立男中音谱行用 M 打标，B 只标男低。旧谱可能使用 B2 的内部编号，按谱行名与实际音乐角色识别。没有男中音时不显示 M。

打开「阿卡贝拉谱 → 听评」。空格播放或暂停，左右键移至相邻小节，输入小节号按回车跳转。单听菜单可以选整组或某一位。按 S（女高）、A（女低）、T（男高）、B（男低）、O（主唱）、V（VP）在听到的位置打标，也可同时点按下方的声部按钮。按住不连发，输入备注时快捷键暂停。按组会标到该组的每条谱行，即使当时没唱；只标一人时先点该行的音符，再点「只标」。

点谱针或记录定位，选复听或循环前后各两拍。备注按回车结束，Shift + 回车换行。误删时点「撤销删除」。导出的 JSON 按拍位排序，含声部、当时发声的混音通道、谱面拍位与秒数、可对齐的原曲位置、备注和复听窗口内的音符。缺入口时音符上下文可以为空。导出不含录音，也不会回写工程。

在已核验的本地编配试听链接后追加 `&review=1&at=4.5&origin=2&through=8` 可直接听评。可选的 `at` 是从零起算的编配四分音符拍位，`origin` 和 `through` 是对听范围在原谱的起止小节号（从 1 起算，含两端）。对听编号经 `measureMap` 换算，新增小节以及所选范围外的小节没有对听编号。缺少录音、原谱节拍不一致或录音已不对齐时没有原曲秒数。

每次按键先保存在同一浏览器，随后同步到本机 `data/listening/<digest>.json`。「仅存浏览器」时可重试同步；显示「未保存」时先导出。日志以试听包摘要或当前谱的内容标识区分，单独调节音量、独奏、静音沿用同一日志。听评 API 按事件合并变更和删除，读取已有文件失败时保留原件。自动测试使用合成谱和临时存储：`tests/listeningMarks.test.ts`、`tests/performance.test.ts`、`tests/test_listening.py`、`tests/e2e/listening-marks.spec.ts`。

## 排练控件

速度栏一直保留可直接键入的 BPM 数字（支持小数）：Enter 或离开输入框提交，Esc 取消。横拖「速度」是另一条入口；只在松手时改工程。拖动声部音量则即时改监听增益，松手才写工程。切分谱和隐藏休止声部只改阅览，不等于静音或选用了某个编配。

工作台「试听与调整」和盲评页的版本分段控件沿用各自原有的拍位/段落映射。对于已有的本地 HTML 对照页，见[保留原页并生成新版控件副本](../third-party/react-bits/README.md)。正式构建不依赖外部 CDN。

「属性 → 校对」与「下一处」、方括号快捷键共用当前分谱和原谱筛选后的可定位问题，每页 30 项。方向键浏览，Enter 定位。只有绑定音符的项目提供编辑，只有有音高的音符提供试听。声域统计独立显示。「谁来唱」下方的「歌手音域」可试唱上下限。未自定义时显示常规参考值，主唱保持原谱。滚轮只改候选，点「听参考音」才发声，点「采用」才设为自定义。锁段可听不可改。

导入框分别显示「识别」和「打开工程」。等待速度确认或打开失败都不表示识谱失败；重试打开复用已有结果。普通编辑提示在悬停、聚焦或页面隐藏时暂停，关闭提示不影响剪贴板。清空选区立即写入一次撤销历史，原按钮提供约五秒的就地撤销；时间到后仍可用工具栏或 ⌘/Ctrl+Z 撤销。后续改谱、换选区或换工程不能借旧按钮撤销新操作。

### 控件适用范围与体验步骤

以下按用户任务整理。编配试听、阅谱、实时监听和改写工程分别维护自己的状态。用带对照版本和锁段的固定试听副本试操作，关闭或刷新即回到原文件。导入与试改音域另用普通工作台和未锁的工程。

| 操作 | 实际入口与体验 | 跨页面处理 |
| --- | --- | --- |
| 同段换版 | 阿卡贝拉谱 → 试听与调整。跳到两个版本都有的小节，再点或拖版本条，检查播放位置 | 工作台和 review/arrangements 已共用 VersionSwitch。旧的独立 HTML 由 review:controls 生成副本。原曲和编配是不同文档，保留页签 |
| 改速度 | 底栏横拖「速度」，或点 BPM 数字输入小数，Enter 提交，Esc 取消 | 工作台、排练室共用 TransportBar。导入速度可以留空，半速记谱会改谱面，均保留原有操作 |
| 看分谱 | 谱面上方「完整总谱」选一个声部，再切回 | 工作台和排练室共用 GlideSelect。排练侧栏保留独唱和声域信息。盲评声部会切音轨，调整声部会改谱，两者不接阅谱状态。对话框内的菜单和提示挂到最近的弹窗，菜单以手动 popover 进入顶层 |
| 隐藏空谱表 | 多声部完整总谱 → 隐藏休止声部，查看有整行休止的谱行 | 与分谱共用显示逻辑，保留全部声音。跟随播放同时执行跳转，继续使用动作按钮 |
| 混音 | 左上声部 → 拖动推子，M 静音，S 独奏 | 实时监听，松手写工程。全曲定位条带小节和密度信息，保留时间轴 |
| 看快捷键 | 写谱栏悬停、键盘聚焦或触屏长按图标 | 谱面操作、连音及记谱声部共用提示。时值有即时预览和可见键位，避免再盖一层 |
| 定位问题 | 属性 → 校对。方向键移动，Enter 定位，回到队列后按下一处 | 原曲、编配、原谱筛选与工具栏共用可定位问题的顺序。每页 30 项，可跨页。没有音符锚点时只定位小节，纯原图事项留在原谱对照 |
| 试唱音域 | Solo + SATB → 歌手音域 → 点最低音或最高音旁的扬声器，听参考音，取消或采用 | 自定义后也可直接选音。取消回到原按钮。勾选前可试唱，锁段只读。音符升降会立即写谱，保留原有操作 |
| 选一个值 | 每段小节数、音色、编配、调整、导入、校对、原谱页、属性、符号分类及导出 | FieldSelect 与分谱共用 GlideSelect 菜单，沿用原表单的值、禁用项与 change 处理。方向键浏览，Enter 选定，Esc 只关闭当前菜单。触屏表单使用系统选择器。独立盲评页依赖原生表单校验和音轨时间映射，保留原生字段 |
| 开关 | 隐藏休止声部、预备拍、可疑音符高亮、导入文字和编配选项 | 共用 SettingSwitch。伴奏多选、分部选择、导出附件、核对确认和自定义音域勾选保留复选框。跟随、循环和节拍器是带定位或播放行为的按钮 |
| 看任务进度 | 普通工作台导入 PDF，观察识别与打开工程两步。异步导出看编码状态 | 共用 JobStateLine。即时导出不造进度，打开失败复用原结果 |
| 收起操作提示 | 选段复制后悬停、下滑或关闭提示 | 普通消息共用 SwipeToast，影响继续操作的错误保留处理入口 |
| 撤销清空 | 同声部先点首音，再按 Shift 点末音，范围条清空后点撤销清空 | 仅当前操作有短时撤销，超时仍可用全局撤销。删除工程不能套用此机制 |

### 回归检查

用相同源谱切换完整总谱和分谱，逐一比较「下一处」分母和属性校对数量。在第二页选中一项后去下一处，再打开属性，核对位置、类型与目标声部。未定位前浏览不移动播放头。分别检查仅有小节、休止符、可发声音符三种情况。焦点移到连音或声部编号时只解释操作，不触发写谱。

## Application

- `src/App.tsx`: separate source/arrangement documents, history, editor and rehearsal.
- `src/lib/types.ts`: canonical note/part/project schema. Time is absolute
  quarter-note beats, not seconds or measure-relative time. Null pitch is a rest.
- `src/lib/music.ts`, `src/lib/engraving.ts`: MusicXML/ABC/MIDI conversion and
  note-to-glyph mappings. The canonical project, not ABC, is the source of truth.
  Independent rhythm voices must not be synchronized to the union of every
  note boundary: this fragments held notes into unreadable chains. Additional
  notation staves represent rhythm layers, not identified performers.
- `src/lib/arrange.ts`, `src/lib/harmonyRhythm.ts`, `src/lib/vocalBreathing.ts`: vocal ranges, voice leading,
  melody adaptation, syllables and physical-time breath planning.
- `src/lib/dynamics.ts`: persistent staff/voice dynamics for playback and audio/MIDI
  export, without writing repeated markings into the canonical score.
- `src/lib/audio.ts`: local sampled playback, score/source transport, loops,
  metronome and offline WAV rendering.
- `src/lib/projectBundle.ts`: portable projects with separate original and
  decoded playback assets, SHA256 verification and IndexedDB restoration.
- `src/components/ScoreView.tsx`: interactive notation and independent phone panning.

## Backend

- `server/game.py`, `server/game_runner.py`: default multi/separate upload vocal
  inference using GAME 1.0.3 Medium, 8 steps. Explicit failure, original events
  and model/input provenance are retained. Optional LRC uses `lyrics_alignment.py`.
- `server/singing_pipeline.py`, `server/singing_evidence.py`, `server/singing_score.py`:
  shared acoustic evidence and notation inference for real uploads and lyric
  review candidates. This path is separate from the older 25 ms vocal quantizer.
  Runtime inference must never read manual reference notes or private candidates.
- `server/app.py`: loopback API, bounded analysis queue and cancellation.
- `server/pipeline.py`: decoding, separation and base transcription.
- `server/multi.py`, `server/yourmt3_runner.py`: optional whole-recording
  multi-instrument inference. Preserve `MT3_FULL_PLUS` classes; the 13 decoder
  channels are not 13 output instrument identities. Do not collapse violin,
  viola and cello or invent separate players of the same instrument class.
- `server/polyphonic_score.py`: polyphonic notation with a 25 ms pitched-boundary
  bound and a local 960-tick collision fallback. One collision must not refine
  an entire song's pitch group. Drum onsets retain the bound; drum durations
  represent hit rhythm, not the decoder's arbitrary 10 ms offset convention.
  There is no short-note filtering or attack deduplication. Multi-mode
  quality refinement starts from native events, never an already-rounded score.
- `scripts/renotate-multi.py`: rebuilds a separate JSON score and audit from
  cached native events without running models or overwriting the old analysis.
- `server/audio_quality.py`: beat alignment, lead/backing proposals, learned vocal
  notes, piano onset evidence and audio-derived harmony.
- `server/rosvot.py`, `server/rosvot_runner.py`: isolated learned word/note boundary
  inference. Context-overlapped chunks preserve long notes across seams.
- `server/phoneme.py`, `server/phoneme_runner.py`: optional isolated CPU inference
  for phoneme-informed boundaries using real FCPE pitch from exactly the selected
  waveform. Keeps native logits, chunk intervals and input hashes; no calibrated
  note confidence is claimed. Adjacent equal pitches merge only when both chunks
  predict continuation across the same cut, never simply because pitch matches.
- Full independent pitch verification and review playback follow the selected
  vocal waveform, not merely an existing lead-hypothesis file. Completing a
  full check on the ordinary vocal stem never marks singer identity accepted.
- `server/vocal_score.py`: joint score-time path. Rhythmic complexity, adjacent
  boundaries and meaningful rests are considered together; it does not discard
  attacks because two events collide on a rounded onset.
  Production monophonic vocal paths use a 25 ms boundary-shift limit. A fine
  score-time grid is permitted when a conventional subdivision exceeds that
  limit; older unbounded quantization remains only for regression comparison.
- `server/vocal_alignment.py`: local pitch-entry, reattack and release evidence
  refines the learned syllable boundaries while retaining the note count and
  pitch sequence. No human-reference delay is applied to the audio.
- `server/vocal_rebuild.py`: reuses a saved vocal stem with a current edited
  project snapshot. It creates a new source document without reseparating audio
  or changing other parts; see `VOCAL_REBUILD_API.md`.
- `server/vocal_input.py`: authoritative saved/enhanced input selection, new-input
  FCPE extraction and source-timeline preservation.
- `server/melband.py`, `server/melband_runner.py`: optional isolated MPS/CPU
  full-vocal separation; it is not a lead-singer identity classifier.
- `server/chordino.py`, `server/audio_harmony.py`: accompaniment-audio harmony,
  explicit no-chord gaps, slash bass and source-time provenance.
- `server/pitch_evidence.py`, `server/voice_verification.py`: stored independent
  pitch curves for source-aligned correction; not note-accuracy ground truth.
- `server/omr.py`, `server/video.py`: external optical recognition and MP4 encoding.

## Current quality priority

P0 is **complete-song multi-part transcription**, clarified on 2026-11-07.
Evaluate the whole mixture, pitched notes, offsets, drums and instrument classes;
clean-singing scores cannot stand in for this outcome. The reproducible
`scripts/benchmark-multiscore.py` freezes complete predictions before acquiring
per-stem labels. BabySlakh is synthetic, with probable training overlap, so this
is development regression and not evidence of real-song generalization.

Lead-melody rhythm remains one component: a dense collection of pitch fragments
is not a useful vocal score. GAME Medium with shared singing notation is now the
default for multi/separate imports; see [current handoff](WORK_COMPUTER_HANDOFF.md).
Shared singing notation version 4 changes only audio-only score inference. It
retains overlapping chunk attacks, notates connected ascending scoops at their
sung destination when contour evidence agrees, keeps short runs, and applies a
bounded positive vocal phase correction from the song's own onsets. Raw GAME
events remain separate; lyric uploads keep their aligned syllable timing.
In the legacy comparison route the learned `rosvot` path precedes joint rhythmic notation;
`acoustic`, `standard` and `legato` remain comparison choices. This is an
engineering choice for rehearsal legibility, not a claim of universally higher
transcription accuracy. The source and old results remain separate.

Joint rhythm version3 prioritizes shared boundaries for touching events before
rhythmic cost, with an audited minimum-break fallback when candidates cannot all
connect. `toAbc` puts timed chord labels on an invisible annotation voice rather
than splitting melody notes. That silent voice is included in `staffMap.voiceIds`
and identified by `harmonyVoiceId`; consumers must map ABC audio tracks through
`staffMap`, not assume one track per part. It has no canonical notes or new staff.

Do not solve this by deleting all short notes, merging all repeated pitches,
stretching rests away, or changing tempo solely to make glyphs larger. Genuine
fast singing, repeated syllables and breath gaps must remain representable.

## Reference-score evaluation

`server/score_eval.py` compares any Coro projects with a private human reference
MIDI in score beats. It is evaluation-only; the analysis pipeline never imports
it, and a reference must never become an inference input or a tuning target.

```sh
.venv/bin/python -m server.score_eval --reference "<private.mid>" \
  --tracks "lead=0;piano=1,2;strings=3" --first-bar-beat 4 \
  --candidate raw=data/<job>/game-raw-project.json \
  --candidate previous=data/<old-job>/project.json --candidate current=data/<job>/project.json \
  --output evidence/<private-dir>/score-eval.json
```

It reports, per section: exact pitch and sixteenth matches, F1, octave-only
matches, duration agreement, and written dotted notes. For the lead it also
reports recovered same-pitch re-attacks. For keyboards it reports sustained-bass
coverage, sub-beat low notes and arpeggio marks. These numbers support a review;
they are not musical acceptance.

## Keeping changes on a shared baseline

Start independent work from a freshly fetched `origin/main` and target the PR
at `main`. When a change needs an unmerged parent, name that dependency in
the PR. Once the parent lands, check the child's base, remaining diff and CI
against `main` before starting another dependent change.

At handoff, record the tested SHA, the actual target branch and any local-only
work. To verify an existing stack, fetch the refs and run
`git merge-base --is-ancestor <head-sha> origin/main` for each PR. Exit 0
confirms that commit is reachable. For a squash merge, trace the original
head to the PR that superseded it and compare the two trees at that merge.
Keep any unmatched work open. A green check on a feature branch only covers
the base tested by that run.

## Parallel worktrees

Keep one workbench at 127.0.0.1:5173 with its engine on 8765. The launcher
checks the checkout, Git revision, frontend target and source fingerprints.
Launching twice reuses that pair. Vite updates frontend code; the launcher
refreshes its own engine after backend edits or a commit once ongoing uploads,
analyses, score recognition and video exports finish. A different checkout or
unknown listener is never stopped. Use offline checks in other worktrees.
Private assets stay in the main checkout and are linked, never committed:

```sh
scripts/link-local-assets.sh "/path/to/main/checkout"
npm run check:arrangement
```

Each worktree keeps its own `data/`. A backend fails interrupted jobs in its data
directory on startup, so sharing one would break another checkout's analysis.
Scripts stored under the linked `evidence/` or `work/` resolve to the main checkout
through `Path(__file__).resolve()`. Use `Path.cwd()` as the import root in
experiments, and print the imported module's `__file__` before trusting an A/B.

Every analysis worker takes a machine-wide lock (`~/.cache/coro/analysis.lock`)
before loading models, so uploads from different checkouts queue rather than
running Demucs, YourMT3+ and GAME at the same time. While waiting, a job stays
`queued` with an explanatory message and can still be cancelled. Offline
experiments use the same lock:

```sh
.venv/bin/python -m server.analysis_lock -- .venv/bin/python my_experiment.py
```

`CORO_ANALYSIS_LOCK=off` disables it (tests, CI); another path selects a
different lock file.

### Repeat an audio experiment without duplicating stored tracks

Use the normal upload/worker path or `server.validate_real_songs`. Both finish
via `JobStatus.finish`. Inference, score generation and evidence capture still
run from scratch. On macOS, before publishing a completed job, Coro looks for
an identical `analysis.wav` among the 32 most recently modified job directories.
It uses a completed job only. That track and each matching Demucs stem (bass,
drums, guitar, other, piano, vocals) can share APFS blocks. Each clone is compared
byte for byte with the fresh result before replacement. Files remain individually
writable and deletable. For two matching local jobs whose requests identify
their own `source.mp3`, the same check also covers the job's MP3 copy,
`original.wav` and selected piano/energy NPZ files. There is no change to
outside originals, scores, evidence, linked files or earlier jobs. This reduces
**retained** space, not the peak space or compute required during inference.

The default search stays inside this checkout's data directory. For a new
experiment you can also point at one trusted, same-volume data directory as a
read-only source of completed tracks:

```sh
CORO_WAV_REFERENCE_DIR=/absolute/path/to/previous/data npm start
```

Keep the new checkout's own `CORO_DATA_DIR` separate. Set `CORO_WAV_DEDUP=off`
to disable sharing for a baseline. Unsupported volumes or a failed match keep
the fresh files. There is no cache server, history rewrite or cleanup timer.
For a new local experiment, preflight the **output volume** before creating jobs:

```sh
python3 -m server.experiment_storage data --check 3 --seconds 300
python3 -m server.experiment_storage output/auditions
```

`validate_real_songs` and the multiscore inference benchmark check before the
batch and each job. Estimate without assuming deduplication: 5 GiB reserve,
1 GiB scratch, 256 MiB per job and 2 MiB per second of analysis. This is not
a quota. Ordinary interactive jobs do not use this batch gate. A completed
worker job records a best-effort `storage-usage.json` (before any later edits).
Logical bytes include shared content. Private bytes are a point-in-time APFS
measurement, **not** a free-space delta; unknown values are null. Links are
not traversed. Re-run the report on a job or experiment folder when needed.

For new offline audition scripts, replace only the final exclusive file write;
keep the normal serializer, versioned file names, hashes and import checks:

```js
import { writeExperimentBundleAsync } from './scripts/experiment-storage.mjs';
await writeExperimentBundleAsync(path, bytes); // same output directory as earlier .coro versions
// For a separate delivery file: await writeExperimentBundleAsync(otherPath, bytes, { delivery: true });
```

The writer uses Python 3 and checks up to 32 recent similarly sized sibling
packages. A matching sample only selects a private clone. Changed blocks are
written from the new serialized bytes; length and SHA-256 must match before
exclusive publication. The package remains self-contained if the reference
is moved or deleted. Delivery and unsupported volumes use a full write. No
existing frozen script, package, browser export or score format is changed.
Use a temporary directory for intermediate PCM, keep and verify the lossless
master. Keep all referenced auditions, original recordings and evidence.

## Local tests and evidence

Unit tests contain synthetic, owned fixtures. Some integration tests optionally
read local evidence, which is not distributed. Never add private song arrays or
recordings to the public repository just to make those optional tests run.

`pytest.ini` scopes the default Python run to `tests/`. Downloaded third-party
tool tests and private experiment checks are not counted as product regressions;
they can still be run separately with an explicit path.

Check normal UI interactions and real browser audio as well as unit tests. A
passing XML round trip proves faithful serialization, not that the model heard
the song correctly. Keep source recognition, score normalization and vocal
arrangement quality distinct in reports.

The browser audio page includes an explicit-marking control for dynamic playback.
`tests/browser-storage.html` runs the real app with isolated in-memory storage to
test failed archival and recovery without modifying the user's browser projects.

## Project persistence

The active workspace lives in browser local storage. `src/lib/library.ts` stores
all projects and immutable named versions in the `coro-projects` IndexedDB;
`projectDatabase.ts` owns its transactions. The recent list is only a view, not
a retention policy. Legacy migration is atomic and never replaces an existing
new-format record. All callers must await archival before switching workspaces
or starting a rebuild. Media lives in its separate IndexedDB or the backend
`data/` tree. Do not change a saved project in place
when re-running models: create a separate result and preserve user edits.

If archival fails, imports and workspace switches must abort before replacing
source/arrangement or clearing undo history. Do not replace that error with a
success toast. Note dynamics persist until changed within their staff or explicit
voice scope; a tied continuation does not set an accidental for a later attack
in the next measure.

`src/lib/localCodec.ts` compresses the workspace and reads legacy recent-library JSON.
Existing uncompressed
records remain readable; public export formats are unchanged. Preserve both
documents before asynchronous rebuilds, not only when their result is opened.

Model installers live in `scripts/`; runtimes and weights remain ignored. If a
new engine needs different dependency versions, give it an isolated environment
and subprocess boundary rather than upgrading the base runtime blindly.

`reviewDraft.ts` persists pending vocal edits, undo/redo, explicit reviewer states
and source position separately from the score. Compare the original vocal
timeline before recovery; never overwrite a newer vocal edit. On Apply, merge
only vocal notes and review metadata into the current project so independent part
edits survive. Evidence and model agreement never mark a checkpoint confirmed.

`server/runtime.py` captures backend code identity when `create_app` runs;
`scripts/runtime.mjs` uses the same hash for doctor and startup. Do not calculate
the live health hash on each request: that would misidentify stale running code
as newly loaded code. The CI suite uses `requirements-test.txt`, not the model
installation environment.

## Recording-to-score regression

`scripts/benchmark-vocal-p0.py` pins SSVD-v2.0 source files by Git blob and SHA256.
The diagnostic and validation groups contain eight disjoint recordings each,
selected in fixed lexicographic order. It freezes predictions, code, models and
audio-derived tempo before reading human note labels. Scoring uses continuous
reference pitch, 50-cent pitch / 50-ms onset tolerances, and for full-note F1 an
offset tolerance of max(50 ms, 20% duration). There is no reference-derived tempo,
timing shift or octave repair. Training-set overlap is unknown; these are small
clean-singing regressions, not a blinded ranking on commercial mixes.

```bash
uv venv --python 3.11 .venv-benchmark
uv pip install --python .venv-benchmark/bin/python -r requirements-benchmark.txt
uv pip install --python .venv-benchmark/bin/python --no-deps basic-pitch==0.4.0
.venv-benchmark/bin/python scripts/benchmark-vocal-p0.py prepare --split validation
.venv-benchmark/bin/python scripts/benchmark-vocal-p0.py infer --split validation --run baseline-v1 --basic-pitch
.venv-benchmark/bin/python scripts/benchmark-vocal-p0.py score --split validation --run baseline-v1
bash scripts/setup-phoneme.sh
.venv-benchmark/bin/python scripts/benchmark-phoneme-p0.py infer --split validation --baseline baseline-v1 --run runtime-v1 --runtime
.venv-benchmark/bin/python scripts/benchmark-phoneme-p0.py score --split validation --run runtime-v1
```

Use a new run name after code changes; evidence is never overwritten and scoring
rejects changed dependencies. `--runtime` evaluates the real subprocess, chunking
and stitching path; omitting it selects the whole-recording research prototype.
Both reuse the same frozen FCPE contour and audio-only beat grid. Results include
raw, legacy 32nd-grid, unbounded joint, and bounded vocal rhythm variants to
separate recognition errors from notation errors. A local inference run, browser
tests and model-free CI are different evidence and should be reported separately.
All downloaded recordings, labels and per-note outputs remain in ignored `data/`:
no explicit upstream dataset license was found, so do not redistribute them.

### Confirmed arrangements

After a singer picks a take, keep its portable `.coro` bundle in the serving
checkout's ignored `output/auditions/` directory. Include the original upload
in the source score. From that checkout, run

```sh
node scripts/confirm-arrangement.mjs selected.coro 'Song title · Approved take' piano
```

Use `original` for the written instruments. An optional final argument records
the revision for older bundles that lack one. The script checks the package,
then atomically replaces only the pointer for those exact audio bytes.
Keep the bundle and its `confirmed-<digest>.json` pointer private. To roll back,
register the previous bundle again. Moving the pointer out of the directory
disables recall for that recording while preserving both scores.

In local Vite development or preview, select the source recording in Import.
Renaming the file works. A different encode follows normal transcription.
The importer verifies the archive digest and embedded recording, then opens
a fresh editable copy. The registration label names this copy, so the library
does not advertise a superseded source revision. The archived file and its
arrangement stay intact. Choosing 从录音重新分析 runs normal analysis. Test both paths
and verify parts, timing, locks and playback tone after reloading.

### Cross-song arrangement auditions

Use one project-independent corpus file under ignored `work/`. Both `dev` and
`holdout` are arrays. Every entry needs a unique `id` and composition-level
`workId`. Put all editions, covers and transpositions of a work in the same
split. Development entries also carry `title`, `path` (relative to the
corpus), zero-based imported `leadIndex`, a short `feature` to listen for,
source provenance and preferably `sourceSha256`. Holdouts can be metadata
only. Already studied reference arrangements and locked regression songs are
outside the unseen set. Keep the corpus, source material, votes and renders local.

With Node 22 and a running local Coro dev server:

```sh
node scripts/draft-auditions.mjs work/round/corpus.json output/round
node scripts/plan-audition.mjs output/round/drafts/SONG_ID
node scripts/plan-audition.mjs output/round/drafts/SONG_ID work/round/decision.json output/round/candidates/SONG_ID
node scripts/render-auditions.mjs output/round/drafts/SONG_ID output/round/candidates/SONG_ID
```

The first command uses the workbench V2 rule arranger with one selected Solo,
SATB, medium difficulty and no VP or transposition. It checks the Solo against
the imported events and saves both scores in a Coro project bundle. The second
command prints the source meter, tempo, phrase ranges, lyrics-onset counts,
transposition-invariant repeated phrase candidates and internal Solo breaks
with pitched accompaniment. An imported tempo represents the written timeline.
These commands do not measure a recording's groove or infer emotion.

#### Reviewing entrances in audition scores

For a 4/4 arrangement with percussion, `publishScore` writes an optional
`ensemble-entrances.json` next to the audition score. It lists the first bar of
each sustained increase in VP activity, counting simultaneous drum sounds as
one attack time. A cue includes the preceding, current and following VP counts,
the pitched parts attacking on the barline, pickups, notes carried across the
barline, nearby common pitches and unambiguous large leaps. A pitch can occur
on both sides without being held. Spoken delivery is excluded even if a
recoverable pitch is present. A plain SATB draft has no such cues.

To cross-check a local take against the corresponding audio job, run
`python scripts/review-audition-pickups.py PATH/arrangement.json --job data/JOB`
in the backend environment. This takes the analysis lock and reads
`project.json`, `original.wav` and `stem-vocals.wav`. It prints JSON to stdout.
Use the arrangement bar for playback and the mapped source bar for the source
score. Times are seconds from the start of the original recording.

Only repeated, unlocked, eligible pitched figures with a steady, matching
3/4 or 4/4 clock and no transposition are checked. An empty result can mean
unsupported input or insufficient evidence. The separated vocal mix comes
from the recording and cannot establish the singer or lyrics. Neither check
edits the project, gates export or gives a musical quality score.

#### Controlled planning comparison

For the controlled planning comparison, a planner supplies a JSON object with
`model` (actual planner identity), `sourceSha256` and `decisions`. For each
chosen break give its exact `first` and `last` bar, `energy` from 1 to 5,
`texture`, `bass` and a musical `rationale`. Supported textures and bass
patterns are declared in `ArrangementSectionPlan`. The runner validates
boundaries and settings, calls the same realizer, and checks the complete Solo,
chords, ensemble, tempo, program and mixer settings against the baseline.
It saves the submitted decisions with the resulting score. Voice leading,
breathing and expression near a new boundary may also change. Model decisions
in the first experiment were supplied by the local development session. The
workbench has no automatic hosted-model dependency.

Render every draft and candidate to completion, then publish a fresh listening
order. These examples create different persistent round identities:

```sh
node scripts/review-auditions.mjs work/round/corpus.json output/round/first.json
node scripts/review-auditions.mjs work/round/corpus.json output/round/blind.json FIRST_ID SECOND_ID
```

Open `/review/arrangements.html?manifest=/output/round/blind.json` on the
local Coro server. The single-version page evaluates the rule first draft. In
a comparison the labels are shuffled per work and stored once. Rate each
version for rehearsal readiness and editing time, then reveal the identities.
Export the scores before clearing browser storage. The mix and each isolated
voice have individually matched loudness. Relative part balance is heard in
the mix. Rehearse with people to judge whether the lines work.

Freeze a candidate, its planner and the singer settings after development
listening. Only then obtain the four unseen scores. Preserve the first render
and its independent rating before taking natural-language feedback. Save each
of at most two revised proposals and ratings under new version directories.
Report readiness, estimated editing time and where the assessment changed for
each song. Keep the actual ensemble and any missing source evidence explicit.

To stage the held-out run after choosing a method, write a local policy JSON
with `mode` (`rule`, `internal-breaks` or `whole-song`), fixed `instructions`
and the exact `model` identity for a model experiment. The freeze command
reads identities only. Following a freeze, add the four admitted source paths,
checksums and lead indices to the existing holdout records.

```sh
node scripts/audition-freeze.mjs work/round/corpus.json work/round/policy.json work/round/freeze.json
node scripts/draft-auditions.mjs work/round/corpus.json output/sealed --frozen work/round/freeze.json
```

A rule-only freeze produces the first scores under `first/`. A model freeze
produces `holdout-inputs/` and includes the policy in each planner brief. Run
the frozen planner once per input and apply its response with
`plan-audition.mjs` into `first/ID`. Whole-song responses may give an ordered
`sections` array instead of `decisions`; the runner validates every section's
label, kind, writing, rationale and complete contiguous coverage. The source,
method and model identity must match. Revisions use the original input, a new
response containing the singer's verbatim `feedback`, a fresh output directory
and the previous candidate directory as the fourth argument. The receipt links
to the previous score by hash and allows at most two sequential revisions.
The freeze covers local planner/realizer code, declared instructions and work
membership. An external model's weights and repeated service behavior need
their own pinned model identifier or local checkpoint.

A rule first draft can freeze a separate `calibrationMode` and
`calibrationModel` in advance. Name the held-out revision directories
`r1/ID` and `r2/ID`. Publish the independent listening page for each round
with `review-auditions.mjs CORPUS NEW_MANIFEST --frozen FREEZE first` (or
`r1`, `r2`). The command checks the source, freeze and calibration round.

The first controlled cohort fixes Solo + SATB. Track the other roster cases
independently: with SSATTB, two singers sharing a register need distinct
musical jobs and staggered breathing; without a dedicated Solo, check who
carries each phrase across hand-offs; with a VP, audition the bass and
percussion together for coincident accents. Compare each written line with
the individual singer's supplied comfortable range before using a generic
range. A changing meter or tempo, swing, lyric stress and any harmony heard
only in the recording require additional source evidence. Record gaps in
coverage alongside each result. These are separate evaluation conditions;
a five-part listening preference does not validate those cases.

### 编配试听谱的节奏复核

录音新编配默认用十六分音符作为最小书写单位。直接编配和推荐编配都在分工、裁段和锁段恢复后采用 `vocal-sixteenth`。统一在 `src/lib/sungGrid.ts` 处理起音、收音和中间休止。网页谱、试听、MIDI 和 MusicXML 共用这套时间，识别底稿保留原始落点。不要在单个编配引擎或导出器内单独吸附。已有手写谱、原曲总谱、旧版锁段工程不自动升级。

运行 `npm run check:arrangement -- --source <录音底稿.json> --verify-export <编配.json>`，查验 `exportMatches` 和 `rhythm`。新录音自动编配的网页谱和 MusicXML 应各有 0 个短于十六分的音符和休止符，包含跨小节延音拆出的碎片。按写出的符值检查，十六分三连音的实际播放时间可以更短。倚音按所附主音和音高顺序单独核对。手改边界会留在报告里。无法排下的密集起音应留给听校，不能删音凑数。试听打包前 `publishScore` 拒绝含自动碎拍的版本，并报告第一处声部、小节和拍位。

改动节奏时运行 `npm test -- tests/sungGrid.test.ts --maxWorkers=1` 和 `npm run test:scripts`。前者覆盖不同编制、锁段重编及工程回读，后者故意让两个导出器和播放时钟一起出错，防止只比较三者是否相同。

在项目根目录运行 `npm run audit:notation -- --manifest <试听清单.json> --out <本地报告.json>`。可以重复传入 `--manifest`，相同编配只检查一次。加上 `--revision <提交 SHA>` 可用同一批工程复查旧导出器。清单、成谱和报告保存在本地。

报告逐声部对照书面音符、ABC 实际解码出的播放事件和 MusicXML 回读结果，检查每小节总长、音高、起音与收音。报告也标出极短音符、休止与孤立连音的位置，方便回到源谱判断。遇到碎音先追查原始起音、收音和附近声部的节拍，再看谱面是否把一个发声事件拆成了多枚记号。原有起音、实际断奏和有依据的三连音都应单独复核。

### 给录音编配的主唱配词

在「阿卡贝拉编配底稿」保留空白歌词输入。本机装有 `mlx-whisper` 且已有 `mlx-community/whisper-large-v3-turbo` 的本地权重时，底稿会保存候选唱词。可用 `CORO_WHISPER_DIR` 指向含 `config.json` 和 `weights.safetensors` 的模型目录，或用 `CORO_SUNG_WORDS=off` 关闭。缺模型时仍然能生成无词稿，分析时不会联网找歌词或下载模型。给定逐句歌词时仍用原来的对齐流程。

录音、混合人声和可用的主唱分轨分别做带时间的词识别。三路使用相同模型，彼此相关。优先用多路共同支持的字词，只有同一句中受到前后可靠词约束的高置信单路词可以补入。单词可以跨多个音，连音、歧义、念白和无依据的地方允许空白。记录中的 `game/word-placement.json` 只供本机校对。编配时在定音、交接和剪段后，按原事件与小节映射把候选写进仍然存在的主唱音，锁定内容优先。听写会出错，尤其是叠唱和多语种。确认后再分发。
