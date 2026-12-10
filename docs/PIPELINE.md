# Coro pipeline (v5)

Status 2026-11-13 (product pivot, see below; audio sections describe the draft-input path). Each node names its layer. A change touches one layer at a
time and must keep raw model output, the previous notation and the current
candidate for comparison. Passing tests or a connected model is not musical
acceptance. Bobby's ear and the human reference score are.

Legend: solid = runs in production; dashed = in progress on a branch;
`(eval)` = evaluation only, never feeds inference.

## 2026-12-11 · 主唱分离器意见相反时，直接指出争议秒数

原先的音高竞争提示要求一串音满足成句阈值；《Attention》第 28–30 小节即使两个分离器实际把声音分到相反的轨，也没有成句提示。现在可在「导入音频 → 多乐器总谱 / GAME」勾选 **本机非商业研究：交叉核对主唱/伴唱分轨**。这额外测量的是波形属于哪条模型分支，**不测量哪位歌手是主唱**，不使用参考谱、歌曲名、听者标注或特定音高。

```mermaid
flowchart LR
    V[同一次上传的总人声] --> A[KARA2 主唱 / 伴唱]
    V -. 本机已安装且用户勾选研究模式 .-> B[另一分离器的两条分支]
    A --> I{输入、主唱、伴唱是否逐文件匹配同一次分离？}
    I -->|不匹配| F[核对失败，不报零分歧]
    I -->|匹配| C[比较两组输出：同标签配对还是交叉配对更相似？]
    B --> C
    C --> D[两个频带、连续多个窗口、两个不同上下文均复现]
    D -->|相反| R[按原录音秒数标疑，原曲总谱可同拍单轨对听]
    D -->|未达到或覆盖不足| U[无可报告的冲突，不等于已确认主唱]
    R --> P[不替换音符，不在争议段推荐起音装饰]
```

- 只有本机具备相应权重和隔离环境才显示选项，**默认关**。第二模型为 becruily karaoke，作者说明仅限非商业用途，商业用途须另行授权。仓库不分发权重，也不在上传时下载或转发音频；没有文件的普通上传沿用旧行为。请求明确要求但环境未就绪时不会偷偷改用单模型。实际复核记录阶段、输入/模型指纹、覆盖秒数；异常或取消与「已检查、没发现」分开。
- **先核对音源，再比较模型。** 同一录音的主唱、伴唱文件本来就等长。旧版只核对路径、帧数及总人声指纹，把两支对调后仍可能报告「已检查」。现在 KARA2 写出文件时按角色分别记录总人声、主唱、伴唱的 SHA-256；交叉核对开始、结束和读回结果时都须匹配同一份分离记录。分轨被替换、推理途中发生变化、旧作业没有这些指纹，都不能产生新的「已检查」。已保存的工程照常打开，不给旧记录补造指纹。这是来源校验，不是对歌手身份的确认。
- 用《Attention》55–75 秒的真实总人声单独重跑两套模型，原配对完成了 5 个模型窗口；在另一份真实分离结果中只对调等长的主、伴文件，第二模型在启动前就被拦下。两次均未改动源谱的六个声部。这与整曲新上传的六处声部分歧是两种检验。
- 全曲按固定 11 秒上下文、相隔 2.5 秒的两套网格检查；不能让同一个末尾窗口自证。短于两套窗口的文件无有效覆盖。只在相同位置、两个频带的**两对交叉分支**都吻合，且不是两支都复制同一波形时报告。未覆盖首尾、两个人同音、模型同时选错及不能分开的重叠人声仍是盲区。
- 先锁定预测，再用已知的两位真人源轨作验收。16 个受控混合中，有 7 个存在可测的连续声部交换；新检查提示 4 个，覆盖 3 对歌手。这 4 例的 7 次成句提示均有真值支持，仍漏 3 个已知交换。这不是商业歌曲的人声准确率。
- 整曲不指定小节扫描：《Attention》178.02 秒中双窗口共同覆盖 170 秒，报告 6 段、合计 8.70 秒。**61.50–63.70 秒**（28 小节后半到 29 小节）两模型对调分支；114 秒之后的重复段也有分歧。64.29 秒后的末音八度并未得到这一检查的身份确认。相同设置在《空耳》有词整曲（覆盖 260 秒）、《bye》（160 秒）均未提示；不能把零提示当成它们全曲正确。全曲交叉核对本机额外约 112、171、104 秒，因设备而异。普通播放、正式 Solo、已锁编配及听者否决不变。

## 2026-12-10 · 倚音已经写对时，不能在识谱之后丢掉

**这是读谱、排版和回放修复，不是声学识别的提升。** 旧的 MusicXML 导入器遇到 `<grace>` 就跳过。用实际 [LilyPond 24a 示例](https://github.com/lilypond/lilypond/blob/6585b76659a42f46040cd8ff12b52c1e2ef94702/input/regression/musicxml/24a-GraceNotes.xml)复现：文件明写 14 枚倚音，旧版再导出只剩 0 枚。即使上游已经给出正确符号，歌手看到的谱和听到的回放也只剩主音。

```mermaid
flowchart LR
    xml[直接导入 MusicXML / MXL 或 OCR 产出的 MusicXML] --> marks{原谱有明确的倚音符头？}
    marks -->|有| group[按谱表、声部和拍位绑定落音，保留顺序与升降]
    group --> paper[五线谱小符头、斜线、成组和连线]
    group --> export[MusicXML：零拍位倚音，不冒充独立节奏音]
    group --> play[单声部回放及 MIDI：在写定的时间窗内发声]
    marks -->|没有| ordinary[不凭短音或滑音补记]
    audio[商业录音中的声学候选] -. 归属和写法另验，不跨层背书 .-> ordinary
```

- 倚音绑定在本声部的落音，可以跨相接的小节线，也可以落在休止符前；不会把休止符唱成主音或把倚音挂到另一声部的下一个字。主音写定的起拍、时值、歌词和其它声部不改。移调时倚音跟随主音，阿卡贝拉 Solo 保留源旋律时也随行。转换成休止符的主动编辑会清掉旧音的装饰。
- 回放优先使用原谱明确标出的 `steal-time-following`。若原谱没指定占用比例，快速斜线与非斜线倚音使用有界的排练默认值；这不是录音测得的时长。要求向前一音借时或另加时长的指示保留在谱与 MusicXML 并提示，本机不会假装按后音借时演奏。复合倚音和弦、打击乐倚音等尚不支持，不冒充已还原。
- 真实验收取 [OpenScore Lieder](https://github.com/OpenScore/Lieder/tree/38c5db510224d9facdc4b08d741fc788cfb58ea8) 固定提交、路径排序的前 20 份谱。10 份含倚音，其中 8 份在歌唱声部写有 **130 枚**：旧版 0 枚，新版 130 枚进入五线谱。用独立读取器 music21 分别读取原始 XML 与再导出的 XML，逐枚核对音高、绝对拍位、书写音值、附点、斜线、落音及第一段歌词，**130/130 相符**。含器乐的全部 187 枚还原 **180 枚**；另外 7 枚为不支持的倚音和弦成员，有提示。普通音符、休止、写定时值和歌词未被改写。原曲中的不完整小节后紧接互补的隐式小节时，旧导入会在中间多等一段：现按实长衔接，不把独立反复段的弱起当成前小节的延续。这不是 PDF 图像识别率，也不是从人声录音判断装饰写法的准确率。
- 可听例：[Harriett Abrams《The Orphan’s Prayer》乐谱](https://github.com/OpenScore/Lieder/tree/38c5db510224d9facdc4b08d741fc788cfb58ea8/scores/Abrams%2C_Harriett/_/The_Orphan%E2%80%99s_Prayer)，第 3 小节“long”前的 D5、E5 倚音落到 F♯5，下一字保持原拍。对照使用同一源谱、92 BPM 和同一独唱音色。采样预载按实际倚音起点选取音高，而非只加载大符头。浏览器的真实采样器在约 1.319、1.442、1.564 秒发出了这三个音，下一字仍在 1.808 秒；不是仅检查合成事件或播放器按钮。不据此替《Attention》未核准的音符定性。

另一次独立的**声学边界**实验只换 GAME 的语言条件，在 Vocadito 元数据明确为 English 的 5 条原开发录音、12 条原留出录音上比较 `zh` 与 `en`；无歌词、Medium 8 步、阈值与整条输入固定。留出组两位标注者的起音＋音高微 F1 分别为 .5680→.5687、.6851→.6925；但 A2 加上收音的 F1 从 .3375 降至 .3324，同音重唱命中 80→79。未达到事先定下的“不吞真重唱且收音不退步”，因此不切默认语言。词的语言、是谁唱、是否把音高经过写成倚音是三个不同问题；本试验不把韩英混唱的《Attention》当成英文干唱。

## 2026-12-10 · 有音高不等于有人唱主旋律

**复现。** 《Attention》旧稿前 4 小节把总人声中的 22 个起音交给了 Solo；同一模型只看 KARA2 主唱分支时，这个窗口为 0。第 28–30 小节旧稿的 16 个音全部传入了编配。原先的离线裁决还能在伴唱有该音、主唱分支证据不足时给出 `A-supported`。这只能证明录音中有人唱了该音，不能证明唱的是前景旋律。用户明确否决的是旧线，不是确认另一个分离模型的全部音符，也不是确认歌手在休止。

```mermaid
flowchart LR
    audio[原录音] --> mixed[总人声 + GAME / 保留原始事件与谱面]
    mixed --> split[分离主唱、伴唱 / 检查原混音及分支音高]
    split --> roles{是否足以分配给 Solo}
    roles -->|强伴唱归属证据| hold[保留源音符，自动编配不分配]
    roles -->|有竞争声线但不能定身份| review[提示复核，不自动换音高]
    listener[听者明确否决一段] --> hold
    review --> listener
    roles -->|可用，且无人否决| eligible[自动 Solo 候选]
    eligible --> arrangement[记谱与编配 / 锁定小节另行保护]
    eligible -. 仅实验，独立变量 .-> onset[连续滑入：随实测曲线回放]
    eligible -. 仅实验，未过关 .-> turn[离散邻音回返：不能仅凭稳定平台拆音]
```

**产品契约。** 自动暂不分配的事件、只供复核的竞争线、听者明确否决的事件分别记录。原谱中的事件始终可查；试听和生成遵守同一归属策略。模型存疑的事件可在编配设置中明确选择纳入，听者否决不被这个开关覆盖。没有可分配的主线时不偷偷改选另一轨；已有工程不自动重算。「未分配」表示没有可靠的编配依据，不代表物理静音。模型之间一致、两个分支不同或两个转写都出现某音，均不等于歌手身份已确定。

**本机验证边界。** 自动门在《Attention》全曲保留原始 478 音，标出 75 音，其中开头第一组 26 音；第 28–30 小节强归属规则没有自动拒绝一个音。试听修订稿另录入听者对这三个原谱小节的否决，16 个音均不进 Solo，不把这个结果冒记为模型召回。相同规则在《bye》《Hurt》和两份《空耳》作业没有拒绝整句，《Out of Time》有 49 音待核对、没有身份真值。这不是跨歌曲自动识别准确率。

同时单独验证了二线竞争检测（只显示提示）。该段 16 音中，14 个符合与伴唱同时发声的筛选条件；其中 2 个有不同持续音的交叉证据，未达到预登记的整句条件。六份实录作业都没有达到整句提示门槛，不能宣称这个检测器能拦住新歌中的同类段落。新上传显示竞争检测的覆盖与分歧数；用户可以直接标记任意小节，不必等它出现在前三条疑句里。

**装饰音独立验收。** 在有较强主唱依据的《空耳》段落试验连续起音滑音，用另一分支上的 pYIN 作复核。22 个候选中 21 个的音高曲线更接近复核测量、1 个更差，改善量的逐段中位数为 47.24 音分。目标音、十六分与八分等原时值及 340 个已接受音符保持不变。这是表演曲线实验，不是离散倚音符号准确率。另以 Vocadito 干唱、固定 GAME 原始事件测试稳定邻音回返：32 条留出录音增加 19 个起音，两份标注分别只匹配其中 1 个、0 个。起音＋音高的**微平均** F1 各自下降（.5776→.5750、.7037→.6988；与此前逐曲宏平均不同）。因此不把回转或约 100 毫秒的平台默认拆成新音，不改正式装饰音识别。独立倚音、真实换字和转音仍需单独标注和听审。相关离线工具：`scripts/probe-vocal-embellishments.py`、`scripts/probe-discrete-turns.py`。

正常上传在归属核对后可附上 `leadOnsetPreview`。只有存在有效实测曲线的音频源谱才出现「试听起音滑音」：A 和 B 用单人音色播放同一份前后乐句，B 只弯曲选中音的起音；可对听原始人声分轨。已有音符被手改、否决、标记归属冲突或缺失证据时不复用该滑音。这个开关既不改变常规谱面/回放/导出，也不表示已识别出一个应书写的倚音。

### 唱词、音区和谁在唱：三项分开复核

在「原曲总谱 → 主旋律疑句 → 这一段跟错了声音？」可输入任意起止小节，不限于自动列出的三句。原唱、分离主唱、分离伴唱和当前 Solo 使用同一拍位，每次只播一个。只有工程实际包含的分支才能播；切换小节会停播，单纯试听不写入否决。分轨的名字不代表歌手身份，分离伴唱中也可能留有主旋律。旧工程不会因此重算。

```mermaid
flowchart LR
    stems[已保存的两个人声分支] --> compare[所选小节：同拍单轨对听]
    raw[原录音和现行 Solo] --> compare
    chart[独立社区谱 / 仅验收] -.-> clock[用非人声伴奏定位，另查唱词和重复段]
    clock -.-> check[分别查节奏、音区、是否唱到同一句]
    check -.-> compare
    compare -->|只试听| keep[不改谱]
    compare -->|听者明确否决| hold[下次编配不分配旧线；不自动代填]
```

《Attention》实测：[TheoryTab 副歌](https://www.hooktheory.com/theorytab/view/newjeans/attention)来自社区、对齐的是 MV，不能直接套本地录音的秒数。冻结后独立扫描两条**非声乐**分轨：以谱的弱起小节映射到本地第 29 小节时，低音匹配排全曲第 2，另一伴奏分轨排第 5，未达到预设的两者各前 3；相隔 24 小节的第 53 小节两者均排第 3。用[独立逐句歌词](https://lrclib.net/api/get/1992281)和本机人声 ASR 复核，钩句每隔约 4.57 秒出现一次，支持第 29 小节是副歌弱起的**候选位置**，不能定位更早的第 28 小节。外部谱不进入推理，也不因配合某支音高而调整拍点或八度。

在这个候选对位上，社区线的低音同音反复在 62.86 秒附近开始，随后于 64.29 秒附近跳高八度。总人声强周期音高在前段 83 帧中有 77 帧接近 B♭3；后段 226 个强帧全在低八度，不能据此断言高声不存在。分离主唱 GAME 在这两小节对社区的 9 个起音命中 0 个，分离伴唱 3 个（固定 50 ms / 50 音分）。这既不是商业录音的主唱准确率，也不是把伴唱整句升级为主唱的理由。独立歌词时序只能定位**句**，不能充当逐音起点。正式谱不写入替代旋律。

**一字多音的独立反例。**《空耳》另取有词输入（342 音），只比较同一份输入。43 个一字多事件组中，固定的“两模式音高与起音一致、同一已知字、音与音相连且前景分支占优”规则只留下 1 组。核对手扒 PDF 第 7 页、第 27 小节的「忙」：谱上是两枚**同音 F♯4 的延音线**，MIDI 是一个持续发音；两种 GAME 模式却都支持 E4→F♯4。于是**不自动发布异音连音线、不把这个字改写成倚音**。高音符一致率、音节一致和声部电平都不能替代写法验收；本例不改变 342 个音或此前 340 音的无词对照。

### 同一文件重传，不把已否决的旧线再次交给歌手

只对工作台当前打开的源谱与**新完成的音频上传**比较。上传时对实际收到的文件字节计算 SHA-256；GAME 保留每个可定位音符在原录音上的起止毫秒和音高。既有作业没有这些证据时不猜，没有后台歌名黑名单。把《Attention》同一文件改名，以 75 秒重新上传，原来的 16 个被否决音只有 7 个在新谱完全相同；其余 9 个的原录音时段变成 6 个音。新旧 ID 看似一样也可能已经指向另一个音；不能按 ID 或按整小节复制判断。

```mermaid
flowchart LR
    previous[当前源谱：听者明确否决的音] --> join{上传字节相同，且两侧都有唯一的相同演唱事件？}
    fresh[全新识别：原录音起止 + 音高] --> join
    join -->|是| recall[按新工程音符 ID 沿用否决，标出来源，可取消]
    join -->|同一文件，旧否决时段的分音变化| changed[新音只列待复核，默认不分配，可明确试唱]
    join -->|不同文件 / 无证据| unchanged[不转移判断]
    recall --> solo[原谱保留；下次生成 Solo 不再采用旧线]
```

不能用相同小节号、标题、文件名、模型建议或刚好相同的 `game-123` 当依据。只对仍有明确录音起止的旧否决音检查新音是否重叠，不整段清空。改变过的识别不是听者已否决：可在编配设置试唱，7 个完全相同的旧音仍不会随开关恢复。手工编辑、删掉的音不继承否决；不修改已保存的编配。取消沿用不会取消在新谱上另做的判断。普通导入 JSON、MusicXML、PDF、便携工程和原样重开存档不做移植。该步骤兑现的是已作的听审决定，不是自动发现新歌中的主唱。

**独立短音的另一种检验。** 在已知单人干唱上，用不同的音符分段模型 ROSVOT+RWBD 提名 GAME 一枚音中可能漏掉的起音，要求每一段都有 FCPE 音高支持。先封存预测，再分别对照 [Vocadito 双人音符标注](https://doi.org/10.5281/zenodo.5578807)。原划分的 32 段留出录音中新增 15 次起音；A1 支持其中 7 次，A2 支持 2 次。计起音和音高的微 F1：A1 从 .5776 到 .5797，A2 从 .7037 到 .6960；含收音时分别从 .2799 到 .2804、.3745 到 .3665。A2 的同音重唱匹配还少了 2 次。

录音 34 的 16.89 秒是一个真的漏音：两位标注者都支持短 B♭3 到 B3；录音 6 的 7.29 秒却都不支持在 C♯4 前多写一次 C4。只有一段留出录音的完整拆分得到两人共同支持，未达到预登记的两段及其它通过条件，故不接入正式分音或装饰符号。这验证的是短音分段，不是认出了印刷倚音。

另一次把范围限到**两个已有音之间的空档**，不拆音、不挪起止。32 条留出干唱只提名 1 音：Vocadito 26 号 4.101–4.240 秒的 E♭2，两位标注者均支持音高及起收。原有同音重唱命中不变。预设要求至少两条不同录音各有受两人支持的补音；实际只有一条，不接入自动补音，也不把这个短音判为书面倚音。

### 一枚音里面听见了两个音高，该不该写成两枚？

这次只检验已知单人干唱的分音，不判断混音里谁是主唱。用同一 [Vocadito](https://doi.org/10.5281/zenodo.5578807) 原文件和同一 GAME Medium、8 步比较原速识别与慢放识别。慢放只用于模型观察：保音高拉到两倍时长，把预测折回原录音秒数；不改歌曲 BPM。先确认开发录音 10 的原速重跑逐事件一致，并用已知三个音检验还原的时钟和音高。完成 8 条开发、32 条留出录音的预测并封存后才分别读取两位标注者的音符。这批录音测过别的方案，不视为第一次遇到的新曲。

```mermaid
flowchart LR
    D[同一单人干唱] --> A[原速 GAME 的音与起止]
    D --> S[二倍时长，仅供同一模型再观察]
    S --> B[把起止折回原录音秒数]
    A --> C[只在一个原音内部试分两或三音，保护首起尾收]
    B --> C
    D --> F[原速 FCPE 逐段核对音高]
    F --> C
    C -. 封存候选，再验收 .-> T[两位标注各自比较：音高、起收、短音串、同音再起]
    T --> N[未通过：不启用慢放拆音，不印倚音]
```

| 32 条留出录音 | A1：音高＋起音 F1 | A2：音高＋起音 F1 | A1 / A2：快音串中的命中音数 |
| --- | ---: | ---: | ---: |
| 原速基线，1,596 音 | .5776 | .7037 | 173 / 155 |
| 整段换用慢放识别，1,776 音 | .5486 | .6080 | 173 / 140 |
| 只采纳原速轮廓也支持的局部细分，1,616 音 | .5817 | .6955 | 175 / 155 |

局部方案在 14 段录音中改了 18 处。同音反复命中保持 105 / 153；计入收音，A1 的 F1 从 .2799 至 .2840，A2 从 .3745 至 .3672。按预设的 50 毫秒／50 音分计，A1 支持其中 7 处的整串起音，A2 支持 0 处。不能把多找到 20 个音或单一标注者的改善报成转音记谱改善。

以下是**评分后**逐处回看，不改变上表与门槛：在录音 17，两人都写 E4→F♯4；候选把第二音定位到距参考约 10 毫秒，但沿用的第一音起点比两份参考都晚约 65 毫秒。在录音 6，两人对同一处分别写两音和一音；录音 4 则两人都写一音，两个模型观察到的音高经过不足以支持再写一次起音。下一轮须分开核对原短句起点和字内换音，不能把“曲线经过这个音高”“又唱了一枚音”“谱上应该用小符头”当成同一标签。这次未接入常规识别、记谱或回放，未改《Attention》或其他保存工程。

### 先检验分离器的声部标签是否可信

用 8 条 [Vocadito](https://doi.org/10.5281/zenodo.5578807) 真人干声构成 4 对，每对轮流担当目标线；目标放在中央，另一条加固定立体声延迟和短混响。再分别让目标比背景响 6 dB、轻 6 dB，共 16 次。角色在分离前指定，开头 2 秒没有目标，剩余 16 秒只统计两轨均有声的窗口。与把厂商的分轨名称当真值不同，在这里两个原始源都已知。通过标准：主、伴两种输出中对应源各自比另一源强至少 3 dB，按参考源的线性投影计算，不用重建误差充当身份判定。

KARA2 在目标较响时 **7/8** 两条都分对；在目标较轻时 **0/8**。与识别总人声相比，分离主唱中的目标／干扰比，在两种设置下的中位变化分别是 **+9.67 dB、−7.02 dB**。而在预先抽掉目标的开头，分离主唱仍可能几乎原电平输出余下的人声。结论是不能凭“分离主唱有声音”或响度就选 Solo；相同录音、声音位置不变，混合相对音量已经足以改变结果。这里是受控的双人重混，**不是 16 首真实作品的主唱准确率**，也不能据此断言《Attention》副歌该由哪一层唱。正式归属和听者已否决的区域均不改。

### 技法与谱面分开验证：两音交替、揉音、同音重复

音高反复摆动不意味着谱上一定要写 `tr`。这次用 [VocalSet](https://doi.org/10.5281/zenodo.1442513) 有演唱指令的单人录音，单测一个问题：能否听出歌手在两个音高间反复交替（trill），而不是同一音高的揉动（vibrato）或同音重复发声（trillo）。这些是**整条练习的标签**，没有逐音的书写指令。计划中的长音 vibrato 四联不齐：数据可用性检查在读音频前就发现缺项，因此用有 vibrato 的音阶和琶音作不同乐句结构的压力测试，不把它们说成完全配对的长音。

```mermaid
flowchart LR
    dry[已知单人干唱] -.-> audio[同一录音与正式 FCPE 音高]
    audio -.-> A[A：两组稳定音高的往返规则]
    audio -.-> B[B：学到的相对音高、强弱和音色变化]
    singers[训练与留出歌手严格分开] -.-> B
    A -.-> frozen[先锁定预测，再对照人工技法标签]
    B -.-> frozen
    frozen -.-> gate{每种易混技法都过关？}
    gate -. 未通过 .-> keep[保留试听对照与原始音符；不印颤音记号]
```

最初只用元音 a 的固定曲线规则，8 位留出歌手的 trill 只检出 3/8，琶音 vibrato 却误报 6/8。另起一次预登记的同录音 A/B，不在这批人身上调阈值：训练池为原先接触过的 12 人；最终测试使用此前未参与该试验的另外 8 人。总计载入并提取 526 条录音的特征；训练池 320 条，其中 312 条有足够依据用于拟合，另外 206 条全部计入评估。以原文件与解码 PCM 散列排除了已知的跨组重复；5 条测试录音的新模型弃权，仍在分母内。阈值固定为 0.5，不做留出集重调。

| 留出结果（按录音计） | A：固定音高规则 | B：有监督候选 |
| --- | ---: | ---: |
| 真 trill 被检出 | 11/21 | 17/21 |
| 非 trill 被误报 | 38/185 | 10/185 |
| 同音重复 trillo 被误报 | 6/24 | 0/24 |
| 音阶 vibrato 被误报 | 5/24 | 0/24 |
| 琶音 vibrato 被误报 | 14/24 | **4/24** |
| 长音渐强渐弱被误报 | 12/23 | 6/23 |

预设门槛要求琶音 vibrato 误报不超过 15%；4/24 = 16.7%，没有通过。**B 在这套独唱练习上确实优于 A，但不接正式自动记谱。** 这不证明跨曲、在商业混音中选择主唱、识别一次性倚音、判断主音方向或定位装饰的起止；没有改动原项目。已知正反例、原音和权重只保存在本机。离线复现：[实验工具](../scripts/probe-vocal-trill.py)；操作见[试听与评估说明](../scripts/render-auditions.md#vocalset-trill-probe)。

## 2026-12-10 · 先听一条完整主唱，再决定哪里需要校对

GAME 的正式主唱仍来自 Demucs 总人声，不自动换成 KARA2 的主唱。疑句提示属于**声部呈现**，不修改识别、记谱、和弦或 SATB，也不会把“没有提示”解释成通过验收。原工程不会自动重算。

```mermaid
flowchart LR
  mix[原声] --> vocals[Demucs 总人声]
  vocals --> game[GAME Medium 8 步]
  game --> A[现行 Solo 记谱 A]
  vocals --> split[KARA2 主唱 / 伴唱]
  A --> review[音区、身份、边界与拍位疑句]
  split --> review
  review --> listen[至多三句优先提示 / 同拍试听 / 可跳过]
  A --> arrange[编配原样保留所选主线]
  split -. 只换 GAME 与其 FCPE 的输入 .-> B[离线候选 B / 相同记谱]
  A -.-> blind[先原唱再 X/Y / 按乐句整段比较]
  B -.-> blind
  blind -. 盲听及手扒谱双重验收 .-> decision[另行决定是否采用；当前保留 A]
```

两首本地 POP 录音的 A 重放与正式谱逐音一致：478/478、432/432。B 从分离主唱完整重跑，得到 394、455 个谱面音；不以增减音数判断正确性。窗口与首尾拍、原录音偏移、源文件指纹和盲标承诺都在运行前冻结。每首四段（身份/八度、重唱/延音、低风险对照、固定随机段），只在私有目录保存音频、投票和揭盲表。原唱、分离主唱和两条同音色 Solo 分别是独立的同长度媒体，不用整团混音代听。

提示排序属于**探索性诊断**：阈值开发用到了这两首歌的证据分布，不是独立留出验证；“已检查”仅指有足够有声轮廓的音符，不是准确率。两模型会共享分离误差，KARA2 的分支能量也不能鉴定是哪位歌手。当前只承诺依据可见、音符不变、可跳过，不承诺前三句就是三个错误。未提供录音或分离主唱素材时不冒用合成音替代。

**采用条件，不是本轮结论：**八段盲听 B 至少赢四段、两首都赢过、最多输一段，无新确认的唱错人、错八度、丢重唱；《空耳》规定的各保护段不退步。用已留存的两种输入的原始事件、各自的声学证据和当前记谱重放，再读手扒 MIDI 打分，整首无条件换源仍未过关：第 45–54 小节精确命中 58→54、全曲同音重唱 67→66。分离版只能作对照或局部候选，不能因此覆盖全曲。新语言条件、重唱分割和装饰音写法均是后续独立实验，不混进这轮盲听。

**独立干声回归：**当前 GAME 设置在原先冻结的 Vocadito 32 条曲目上重跑原始事件，音高＋起音的逐曲宏 F1 为 A1 58.6%、A2 70.7%；再计收音为 28.7%、37.8%。容差 50 ms / 50 cents；收音用 50 ms 或参考时长 20% 取较大值。两位标注员分别计分，没有寻找最佳移调或时间偏移，也不是商业混音正确率。运行入口和盲听记录的用法见 [试听渲染说明](../scripts/render-auditions.md)。

<a id="jazz-ballad-transfer"></a>
## 2026-12-07 · 爵士流行和抒情流行的跨曲验证方案

**已验收的范围。** 《Fragile》V9 以作者写好的九行合唱谱为基础。保留原有分部和换音，删减前奏，结尾两次重现开头，第二遍渐慢渐弱。它检验了 Coro 能否保住好编配，并按歌手的意见修改。自动编配要另外从没有答案的源谱起步。

**本地实测。** 对 V9 第 3 至 62 小节按声部统计不同起音时刻，排除休止、静音和延音续音。S1 起音 299 次，其中 273 次与 A1、T1 同时，83 次与 Solo 同时。男中音 213 次起音中有 196 次与低音同时。两类重合允许相交。早期试验曾多加 74 次 S2 和 77 次 T2 起音，恢复原编后才获得认可。这些观察提出一个假设，几个声部能共享一句节奏，且各组与主唱之间有分工。所有计数只用于诊断，禁止当作生成配额。

**现有缺口。** `arrangementAdvisor.ts` 遇到明确鼓点、低音与和声时优先走律动路径。带鼓刷的抒情曲也可能有很重要的钢琴弱拍。`jazzComping.ts` 已经读取同时奏出的多音，但依靠单轨、四拍子和全曲弱拍占比。分解和弦、只在副歌出现的切分、三拍子和摇摆都可能落在判定范围外。`arrangeJazzBallad.ts` 已考虑三音、七音、色彩音和相邻和弦的声部连接。第一轮保持这些因素不变。

以下为提案，尚未启用。

```mermaid
flowchart LR
    input[确认主唱与可用源谱] --> split{已有合唱分部}
    split -->|有| preserve[保留分部并按指定段落改写]
    split -->|无| evidence[逐句读取低音、伴奏落点、主唱重音和休止]
    evidence --> groups[选择共同节奏与可独立行动的声部]
    groups --> voices[分配和弦音、接唱与呼吸]
    voices --> form[处理重复段、首尾和力度速度]
    preserve --> check[总谱和分部试听]
    form --> check
    check --> keep[盲选、记录返工、锁定认可段落]
```

### 分轮验证

1. **先听节奏。** 按换气、和声到达点和重复句划分乐句。分别收集低音落点、键盘或吉他的一组和弦攻击、鼓的重音，区分反复出现的预拍和一次性的经过音。每句比较保留持续音、选取原有切分、主唱留白时接唱三种做法。密词下避免抢字头，分组共享起收与换气。低音转位改变时，内声部可以保持。证据不足就沿用原有分句，保留长音和安静的段落。先支持现有四拍子输入，三拍子、摇摆另作反例，不能强行拉直到十六分网格。
2. **再听和声与线条。** 固定胜出的起音，只换配音。以原谱低音和主唱长音为约束，检查三音、七音如何解决，色彩音由主唱唱出时避免不必要的重复。比较共同音保持与级进移动。用单部回放找难唱的跳进、拥挤的音区和无处换气的长句。二部只在补足必要和弦音、接力换气或回应时加入。人数不够时先保低音方向、辨识和弦的音和最重要的一条上声部。
3. **最后听全曲。** 固定局部配音，比较重复段的层次。首尾回扣仅在曲中已有可辨认动机且能接回和声时使用。另保留直接入歌、留白收尾等候选。音节随发音长短和重音选，渐慢、渐弱由乐句收束决定。模型可比较候选并解释取舍，落谱仍走同一实现器。普通重编可复现，变体由用户触发。

### 怎样判断能否推广

- **材料隔离。** V9 只作回归和演唱参照。开发时用不含合唱答案的《Fragile》源谱，加两首可靠新谱，一首有明显弱拍伴奏，一首以持续和声为主。另封存四首未参与调试的曲目，覆盖带鼓刷的抒情曲、无鼓切分、稀疏慢歌和非直拍。翻唱、移调和同曲异谱放在一组。缺低音或和弦依据的输入单独标注，不能用手写分部补齐后计入生成成绩。
- **公平试听。** 先做每首主歌接副歌及尾声的短对照，再听全曲。固定输入、歌手人数、音域、速度、音色、响度和 Solo，随机排列新旧版本。每轮仅改一层，保留两版都不要的选择。记录最想保留和最难唱的一句、理由及预计修改分钟数。首次生成与反馈后版本分开记分。
- **建议的上线条件。** 锁段、Solo、时值和音域安全检查通过。冻结候选后一次生成四首，至少三首由歌手判为可直接排练或只需轻改，且新写法相对旧版在至少两种音乐情形中获选。若只改善切分型歌曲，则限定该情形启用，保留旧路由。四首只够筛选方向，不能据此承诺跨曲风质量。

设计参考包括 [Berklee 的声部连接示例](https://online.berklee.edu/takenote/voice-leading-for-guitar/)（相关段落）及 [Deke Sharon 的阿卡贝拉编配课程](https://www.acappellamasterclass.com/course/arranging-with-deke-sharon/)（公开目录中的背景声部、织体与音节）。上面的参数与验收条件是 Coro 的试验设计。

## 2026-12-06 · 爵士抒情的弱拍和弦与接唱（本地候选）

```mermaid
flowchart LR
    score[主唱与带色彩的和弦谱] --> track{四拍子伴奏是否反复在弱拍同时奏出多音}
    track -- 否 --> phrasing[沿用随伴奏分句]
    track -- 是 --> comp[按主唱密度与段落选择实际和弦落点]
    comp --> bass[低音守住根音与转位]
    comp --> upper[上三部联合配音并保留色彩音]
    upper --> relay[主唱持续且句尾有空间时接唱]
    bass --> review[换气与锁段检查]
    relay --> review
    phrasing --> review
    review --> versions[保存写法与前一版供试听]
```

只在已有的爵士抒情推荐路径上判别伴奏。按单轨收集多音起奏，避免把主唱的切分或单音分解和弦当作合奏节奏。易唱版减少落点并省略三连音接唱。旧工程保留原写法，可主动换用推荐设置。参考编配仅用于研究和验收，生成时只读输入总谱。

和声写作参考 [Open Music Theory 的爵士配音章节](https://human.libretexts.org/Bookshelves/Music/Music_Theory/Open_Music_Theory_2e_%28Gotham_et_al.%29/06%3A_Jazz/6.03%3A_Jazz_Voicings) 的三音、七音和延伸音处理。低音与和弦分开组织的做法参考 [MJP 的 Bossa Nova 伴奏示例](https://www.mjpguitartuition.co.uk/free-guitar-lessons/bossa-nova-guitar-rhythm-for-beginners)。节奏取自每份原谱。

## 2026-12-05 · 按实际人数编配第一稿（本地候选）

```mermaid
flowchart LR
  A[总谱或已确认的草稿] --> B[找主旋律与叠唱]
  B --> C[分句、检查重复、和声、低音与鼓]
  D[团员人数与可选音域] --> E[推荐写法与全曲长度]
  C --> E
  E --> F[本机比较至多三份候选]
  F --> G[核对主唱、锁段、小节映射与声部]
  G --> H[一份初稿与重点试听]
  H --> I[选段调整与同句对照]
  I --> J[选用版本或锁定选段]
  K[旧工程沿用原设置] --> G
```

`local-1` 只按源谱证据和阵容推荐。声部人数决定分部上限，鼓轨为 VP 提供依据。主唱从多音声部取上声线的选择可试听。缩短前奏要求确有完整重复，提前收尾要求主唱结束、鼓停止且伴奏显著减少。保留完整原谱，可改回全曲。

新编保存落实的选项、写法理由、试听窗口和原谱小节映射。普通重编复用选项与调整记录。局部调整限制在已选范围内，不改主唱和锁段，无安全改法时给出提示。自动检查只排除技术错误，初稿的音乐质量由排练与盲听决定。

## 2026-12-05 · 律动编配 G，S2 接唱与尾段收束（本地候选）

```mermaid
flowchart LR
  A[完整原谱] --> B[保留原有编配与分部叠唱]
  A --> C[按伴奏轨找反复出现的节奏和走向]
  B --> D[避开 S2 已有音和换气]
  C --> D
  D --> E[用当下和弦和相邻声部筛选短答句]
  E --> F[加入 VP 后按指定末小节收束]
  F --> G[恢复锁定段并保存与原谱的小节对应]
```

在低音律动中选 S2 后，可打开「S2 接唱伴奏动机」。S1 延长或休止时也能进入。没有反复出现的伴奏材料或没有安全的音高走向时保留原写法。结束小节留空时保留全长，指定的结束点不能截断主唱和锁定段。实时监听在压缩后乘 1.2，导出增益独立。验收位置与范围见 [项目进度与试听记录](PROJECT_TRACKER.md)。

## 2026-12-05 · 律动编配 F，低音发展与扩编（本地候选）

```mermaid
flowchart TD
  P[PDF 分页识谱] --> Q[核对印刷重升降号与延音线]
  Q --> S[可回看原谱的完整工程]
  S --> G[旋律、伴奏逐拍和声与低音轨]
  G --> E[基础律动编配]
  E --> B[保留前奏和支点，按乐句发展重复低音]
  B --> V[从同时发声的音分出 Solo 上声线]
  V --> D[S2 及合唱承接原谱叠唱，空档另写答句]
  S --> K[原谱鼓轨]
  D --> H[单人 VP 与合唱对齐]
  K --> H
  H --> A[锁段还原、检查与新旧版本试听]
```

低音发展、上声线拆分和单人 VP 可独立选择。拆分只在低音律动加 S2 时启用，使用原谱起音和实际持续区间，保留来源锚点。识谱修正要求印刷符号、连线、相邻小节与目标音高一致。详见[本轮证据与试听位置](PROJECT_TRACKER.md)。

## 2026-12-04 · 色彩音 E：小三和弦不加与三音成半音的九音（实验，待听）

D 剩下的伴唱内部摩擦，全曲只有一种：Cm(add9) 上女低 E♭4 与女高 D5 成大七度（15 拍）。低音已是 C，三个高声部要唱 D、E♭、G，在三条声部的音域内 D 与 E♭ 无论怎样排都相距大七度、小九度或半音；在配音评分里加惩罚不会改变结果。E 因此在小三和弦上不唱与三音成半音的九音（用回 C 的唱法），大三和弦的加九音、六音照唱。

```mermaid
flowchart LR
  K[原谱逐拍和声 + 伴奏写的九音/六音] --> M{色彩音与三音成半音？例：Cm 的 D 对 E♭}
  M -->|是，E| C[不唱色彩音，用原配音]
  M -->|否| D[按 D 唱出色彩音]
```

| 指标（88 小节） | C | D | E |
| --- | ---: | ---: | ---: |
| 伴唱唱出伴奏写过的色彩音（拍） | 104.0 | 130.0 | 120.3 |
| 伴唱内部小二度/大七度（拍） | 35.6 | 46.3 | **35.6** |
| 感官粗糙度（A 为 0.489） | 0.427 | 0.448 | 0.440 |
| 四声部同时发声比例 | 0.764 | 0.765 | 0.774 |

E 保留 D 约三分之二的新增色彩，伴唱内部摩擦回到 C 的水平。D 与 E 的 Solo、Bass、和弦标记由脚本断言相同。工作台：「伴奏色彩音」下拉框第三项。是否保留由 Bobby 听第 29–32、53–56 小节决定。

## 2026-12-04 · 律动编配：内声部唱出伴奏写的加九音、六音（实验，C/D 待听）

```mermaid
flowchart LR
  P[原谱逐拍和声计划] --> K{该和弦含伴奏持续写着的加九音或六音，且没有七音？}
  K -->|否| V[原配音规则]
  K -->|是，开关打开| W[与缺七音同等权重：缺少色彩音的配置要额外付出代价]
  W --> R[三音、声部间距、避开 Solo 小二度/小九度仍优先；常见替换是重复的根音或五音]
  R --> V
```

只在「原谱伴奏逐拍和声」下才可选（工作台：编配设置 → 和声来源 → 原谱伴奏逐拍和声 → 内声部唱出伴奏写的九音、六音）。用最新识谱（3045/3045）生成，C 与 D 的 Solo、Bass、和弦标记由脚本断言完全相同，只差这一个开关。

| 指标（88 小节） | C 原谱逐拍和声 | D C + 唱出色彩音 |
| --- | ---: | ---: |
| 伴唱唱出伴奏写过的色彩音（拍） | 104.0 | **130.0** |
| 伴奏没写的色彩音（拍，越低越好） | 90.5 | 94.3 |
| 伴唱音有原谱伴奏支持 | 0.857 | 0.856 |
| 感官粗糙度（Sethares/Plomp–Levelt，6 个泛音；越低越顺） | 0.427 | 0.448 |
| 伴唱内部的小二度/大七度音程（拍） | 35.6 | 46.3 |
| 女高/女低/男高起音 | 139/117/114 | 138/116/114 |

参照：A 默认整小节推断的粗糙度为 0.489。D 更「丰富」也更紧：增加的 10.6 拍伴唱内部二度主要来自 Cm(add9) 时女高 D5 与女低 E♭4（隔八度的小九度，仍在原谱伴奏里）。这正是丰富度与协和度的取舍，指标不能代替耳朵判断；先给 Bobby 听第 25–28、29–32、61–64 小节，再决定是否保留、是否要求色彩音只放在女高/与三音隔开。默认、A、C 均不变。

## 2026-12-04 · 识谱：落在印刷符头上的休止符；审计器去掉假差异

```mermaid
flowchart LR
  R[homr 页面 MusicXML 中的休止符] --> H{PDF 矢量层：休止符正落在唯一一个印刷符头上，附近没有印刷休止？}
  H -->|否| K[保持原识谱]
  H -->|是，且该符头已被读成同音高音符，休止符正好让声部超拍| D[删除重复休止；其他音的起拍不变]
  H -->|是，且符头未被读出，休止符是紧跟 backup 的第二声部、与同起拍同时值的和弦并列| C[改为该和弦的和弦音，按调号定变音；无临时记号才改]
  D --> V[逐音核对：除被改的那个元素，所有音符起拍与时值不变，否则回滚]
  C --> V
```

《Out of Time》长笛第 42、58 小节印刷为 E♭5+G5 四分音符和弦。homr 在第 42 小节把 G5 读成第二声部的四分休止（漏音），在第 58 小节先在 G5 上多读了一个四分休止（整小节被推后半拍、超出 1 拍）。同一份 18 页 PDF 正式重传（作业 `f99b4212…`），只改变这两小节：其余 9 个声部、套鼓（1089 鼓头）和所有其他小节的音符逐一相同；以新原谱重新生成的默认编配与「原谱逐拍和声」编配也与旧版逐音相同。

审计器（只评估，不进入识谱）修正了五类会误报错误的情况：精确匹配改为整条符号对齐（相同休止不会被多出的休止「抢」走配对）；全音符二度挤开的符头仍属同一和弦列；居中的整小节休止按第 1 拍排序；无符干、带加线的全音符按加线所连的谱表归属；同一小节内重复的临时记号和跨系统、合并键改号（Synth 4 → Synth 3）的延音线继续沿用变音。旧作业 `90591a3e…` 用新审计口径为 **3043 / 3045**，此前报 3033 / 3045——这 10 个只是评判修正，**不是识谱收益**。

固定新口径比较：**3043 → 3044 / 3045（99.93% → 99.97%）**，非鼓音符 2389/2389，印刷休止 655/656。

第二步（同一模块，反方向）：印刷休止 homr 没读出时，该声部在自己的两个符号之间留下一个**恰好等于该休止时值**的空洞，且这两个符号在原图上正好夹住休止符形。只有一条声部符合、附近没有已识别的休止、插入后其他所有音起拍不变时才补回。《Out of Time》Vocal 第 43 小节第二声部第 2 拍后半的八分休止由此恢复。第三次正式重传（作业 `b4a6a54d…`）只改变这一小节，套鼓与编配逐音不变：**非鼓印刷音符 2389/2389、休止 656/656，3045/3045**。这是此版 PDF 的同小节、同谱表逐符一致；不包括连线、力度、歌词等非音符符号，也不证明扫描件或其他排版软件导出的 PDF 同样准确。

## 2026-12-04 · 律动编配：伴唱跟随原谱伴奏的逐拍和声（实验）

没有印刷和弦符号时，默认的律动编配每小节只推一个和弦（直方图统计整小节所有音）。《Out of Time》的电钢琴和电贝斯常在第 2 拍后半换和弦，而且持续写着七音、九音；一小节一和弦既漏掉换和弦，又把伴奏没写的色彩音交给伴唱。新选项改由已有的「原谱和声解释」（`interpretSourceHarmony`，逐拍读伴奏与低音、动态规划连成乐句）给出和弦计划，再交给原律动配音器。

```mermaid
flowchart LR
  W{有印刷和弦符号？} -->|有| K[使用原标记；N.C. 区间直接报错，不推断覆盖]
  W -->|无| P[原谱伴奏逐拍和声计划：根音、性质、实际低音]
  P --> M[同根、同性质、同低音的相邻片段合并]
  M --> H{伴奏持续半个和弦以上的 2/6/7/大7 度色彩音，且不与核心音成小二度？}
  H -->|是| C[加入色彩音，并按实际所唱音命名：Ab + G = Abmaj7]
  H -->|否| N[只用核心音]
  P -->|证据不足的片段| F[沿用整小节推断]
  C --> R[按调号拼写根音：降号调写 Db/Gb，不写 C#/F#]
  N --> R
  F --> R
  R --> V[原律动配音：换和弦重新落字；伴唱与 Solo 的小二度和小九度都避开]
  V --> B[Bass 空档仍按整小节和声补，低音律动与默认版逐音相同]
```

固定同一份最新识谱（作业 `90591a3e…`）、同一条 Solo 和同一条 Bass（逐音逐字相同，脚本断言），只改「和声来源」一个开关：

| 指标（88 小节，越高越好除注明） | A 整小节推断（默认） | B 键盘与低音确认 | C 原谱逐拍和声 |
| --- | ---: | ---: | ---: |
| 伴唱音落在原谱伴奏同时发声音级内的比例 | 0.703 | 0.744 | **0.857** |
| 伴奏没写的色彩音（拍，越低越好） | 169.5 | 152.6 | **90.5** |
| 伴奏写了、伴唱也唱的色彩音（拍） | 76.0 | 78.0 | **104.0** |
| 和声对数里小二度/大七度音程（拍，越低越好） | 41.6 | 41.4 | **35.1** |
| 女高/女低/男高起音数 | 73/42/38 | 83/51/58 | 139/117/114 |
| 和弦数（小节内换和弦） | 88（0） | 97（9） | 183（109） |
| 伴唱与 Solo 小二度（拍） | 1.5 | 1.5 | 1.75 |

改进的来源：A/B 在第 2、6 小节伴奏是 B♭/D/F 时女低仍持续 E♭4，与 D 撞音；C 按原谱先 B♭ 后 Cm，消除这一撞音。和弦线按实际唱的音命名（例如 Fm7 不会被写成 Fm），开头不再出现 A/B 的「整小节 Cm7」笼统标记。

仍未解决：女低 G4 叠在 B 的 A♭2 上方（大七度隔两个八度）共 23 拍，是 A♭maj7 的本色，但放在内声部偏紧；伴唱与 Solo 有 1.75 拍小二度，都来自原 Vocal 谱表里同时写的两条线（Solo 尚不是一个人能唱的单线）。C 的起音约为 A 的 2–3 倍，指标更好不等于更好听，也可能更碎——**必须由 Bobby 听单轨和总混决定**。工作台：「重新编配 → 低音律动 → 编配设置 → 和声来源 → 原谱伴奏逐拍和声（实验）」；默认和旧工程不变。

## 2026-12-04 · 双声部挤出小节线时，按印刷节奏重算起拍

```mermaid
flowchart LR
  M[homr 小节超拍] --> S{单谱表双声部、每个符号可唯一对应？}
  S -->|是| V[按符干方向分声部，读连梁、附点和休止]
  V --> G{两条声部各自填满拍号、横向次序只有一个解？}
  G -->|是| R[保留音高与符号 ID，重写小节内起拍、时值与连梁]
  S -->|否| K[保留原识谱，供校订]
  G -->|否| K
```

18 页正式重传，只改变 Vocal 第 42、62 小节；两个 4/4 小节的最晚发声终点原为 6 拍、5½ 拍，现均为 4 拍。第 42 小节起首的和弦是十六分音符，后面一组是附点八分；第 62 小节高声部 C6、G5 都是十六分，末尾的休止和两音属于朝下符干的声部。原 MusicXML 的 4572 个音符/休止符 ID 及所有音高保留，没有删音、按比例压时值或改速度。曾认可的第 23–24 小节未变。

同口径非鼓逐符：音高及写出时值由 **2375 → 2383 / 2389**，休止符 **650 / 656** 不变，合计 **99.34% → 99.61%**。两个小节另按原 PDF 的各声部起拍逐项检查。新原谱重新生成的和声 A/B 只切换小节内换和弦选项；Solo、Bass 相同，两版第 25–28 小节可分别单听男高和总混。这不替代歌手听审，也不会替歌手从整条 Vocal 的叠音中决定主线。

## 2026-12-04 · 尾声的重降号与跨小节延音

```mermaid
flowchart LR
  P[原 PDF 的重降或重升符号] --> H{能唯一对应谱号、符头和 MusicXML 音符？}
  H -->|是| N[保留原音名，校正临时记号及发声音高]
  H -->|不确定| R[保持原识谱]
  N --> T{弧线两端、同谱表相同音、时值无缝？}
  T -->|是| S[写入延音两端；回放只发一次音]
  T -->|否| K[不合并起音]
```

《Out of Time》第 79、87 小节，电钢琴右手和合成器都写的是 **B𝄫3（等音 A3）**，不是 B3。每处延续到下一小节。这次只凭 PDF 的明确重记号和连接两端的弧线恢复：独立重传相同的 18 页，改对 5 个音高、恢复 4 处延音。Coro 的实际回放事件每处为一个持续 8 拍的 MIDI 57。其余识谱音符、鼓轨和已交付的和声 A/B 不变。

审计器另有两处漏判：贝斯与钢琴左手 8 个已经正确的 G♭2 续音原先被错算为 G2；3 个带加线的印刷休止符（第 42、43、81 小节）漏进了分母，旧识谱其实读对。修评判口径使**同一份旧输出**从 3009/3042 变为 3020/3045 个匹配，不是识谱收益。固定修正后的口径再比较，这次实际识谱使非鼓音符（同小节、同谱表、同写出时值及音高）**2370 → 2375 / 2389**，印刷休止符 **650 / 656** 不变，合计 **99.18% → 99.34%**。未给有歧义的谱表归属或跨系统弧线强行定音，不能据此声称所有尾声和弦都已验收。

## 2026-12-04 · 从有证据的印刷套鼓重建无固定音高鼓轨

```mermaid
flowchart LR
  P[逐系统 homr 原识谱] --> C{鼓件名、打击乐谱号、小节线均对应？}
  C -->|否| R[保留原结果]
  C -->|是| D[读取符头、符干、连梁与两个节奏声部]
  D --> G{套鼓布局明确，所有有击打小节的声部时值都成立？}
  G -->|否| R
  G -->|是| U[写出单行无固定音高鼓谱、GM 鼓件和原图锚点]
  U --> A[原曲播放、分轨试听；鼓音不参与音高和声推断]
```

正式重传同一份 18 页《Out of Time》PDF，88 小节。之前 Drumset 被当作低音乐器，1063 个有音高事件、0 个可辨认的鼓件。新版得到底鼓、小鼓、闭/开踩镲、铃鼓五种鼓件。独立按原 PDF 的谱间位置和笔画读时值，在**同小节、同鼓件、同写出时值**下，1089/1089 个鼓头及 170/170 个印刷休止符相符（不统计隐藏鼓谱表时补的空小节）。用 Audiveris 的另一套小节几何复核有鼓的段落，节奏声部、拍内位置和时值也一致；两者共享鼓件布局约定，非独立听觉真值。其余九轨对比迟入修复版，MusicXML 音符和小节逐一未变。已查看首页鼓谱，生成前四小节鼓单轨与总混。

此路只支持可完整辨认的 Leland 矢量谱和已验证的套鼓布局；扫描件、无法区分的自定义鼓件、漏了小节线或仅部分小节通过验证时不自动写回。原始 homr 输出始终另存。

## 2026-12-04 · 律动编配：听得到小节里面的和弦变化（实验）

88 小节 PDF 识谱工程没有印刷和弦符号。原先每小节只推一个和弦，换和弦前后的音一起进入统计；即使电钢琴和电贝斯在同一拍明确换了和弦，三条伴唱也可能一口气唱过去。这和 69 小节、有 139 个标记和弦的底稿是两种不同的输入。

```mermaid
flowchart LR
  W{有源和弦标记？} -->|有| K[使用原标记，保留无和弦区间]
  W -->|无| A[原逐小节推断]
  A --> B{实验开启，键盘和独立低音共同换和弦？}
  B -->|支持明确| C[在实际起拍分开和弦，保留已写的共同音]
  B -->|证据不足| D[保留原小节假设]
  K --> V[原 SATB 配音及换气]
  C --> V
  D --> V
```

两版固定同一份 **88 小节截图工程**，不混入迟入声部修正。旧版 88 个和弦全在小节线，新候选有 9 处在小节内。第 28 小节电钢琴与低音写的是 Gm → Cm（第 2 拍后半）；旧编配是一整小节 Cm7，新编配男高唱 D → E♭，女低保持 G。全曲女高/女低/男高的发音数 **81/53/36 → 87/57/59**，三声部与 Solo 同时唱出小二度或小九度的时长两版均为 **0 拍**。这不代表所有和弦都准确，也不代表 Solo 的同谱表重叠音已校订。

工作台「重新编配 → 低音律动 → 编配设置 → 跟随键盘与低音在小节内换和弦（实验）」；旧工程及默认不变。单轨和总混分开试听，听感仍待确认。

## 2026-12-04 · 迟入声部保留谱表所在的小节

```mermaid
flowchart LR
  P[原谱每个系统的乐器名单] --> T[跨系统拼接：先补迟入前各小节的休止]
  T --> M[按乐器和页码合并 MusicXML] --> W[Coro 总谱与回放]
  P --> B[独立读取各谱表的小节线]
  B --> Q[同页、同乐器、同谱表、同小节逐符核对]
  M --> Q
```

同一份 18 页 PDF、同一 homr 和文字层设置，重新正式上传。原第 8 页长笛只在第二个系统出现，旧合页却先放音符、再在页末补空小节，所以第 42、44 小节的音跑到了第 39、41 小节。第 2 页的 Voice 也提前了三个小节：首音现回到第 9 小节。不是改音高、歌词或速度。

旧的整页顺序指标不会惩罚这种错误。要求**同一小节内**音高及写出时值均匹配，旧版与新版分别为 **2318 → 2362 / 2389 个音符**；休止符类型及时值 **629 → 647 / 653**。合计 **96.88% → 98.92%**，分母为非鼓印刷符号，没有把系统省略的空小节算作印刷休止符；不是全谱（含鼓）准确率，也不验证每个音的起拍。遇到无法可靠定位小节线的谱，审计不报这个指标。

## 2026-12-04 · 默认产出改为饱满版

上一轮那三项（内声部随和弦换字、女高随合唱入拍、低音补满）全部默认关闭，
所以「打开 Coro → 点生成」拿到的仍是旧的薄版：量到的收益没有进入体验。

现在的规则：

- 新建编配选到「低音律动」时，三项默认打开；
- 已保存的工程保持自己的选择；重新生成时，只有**从未选过**的项补成饱满版，
  用户明确选过的 `plain` / `static` / `source` 一律不动；
- 换到非律动方法时清空这三项，避免泄漏到别的引擎；
- 音频转写来源仍走普通方法：那里的主旋律是模型候选，不自动切到律动引擎。

重新打开现有的《Out of Time》工程直接生成：

| | 旧 | 现在 |
| --- | --- | --- |
| 四声部齐发 | 0.504 | **0.691** |
| 和弦音覆盖 | 0.727 | **0.798** |
| 与主唱半音 | 0 | 0 |

界面核对：导入 → 生成阿卡贝拉，编配设置里三项均已勾选，生成的谱面是
`Solo + Soprano + Alto + Tenor + Bass` 五个声部。

## 2026-12-04 · 三首歌同一个 A/B：补上和声地板，女高不再断

只在《Out of Time》上量容易把「这首歌的特殊性」当成通用收益。这一轮把《空耳》、
NewJeans《Attention》和《Out of Time》都跑同一组对照：同一源谱、同一 Solo、同样
速度与编制，只切 `harmonyTexture` 与 `sopranoEnsemble`。

```mermaid
flowchart TD
  S[源谱: 主唱 / 低音 / 和弦] --> L[低音落位]
  L --> G{该和弦有源低音吗?}
  G -->|有| K[照源低音]
  G -->|无| F[用该和弦自己的低音补<br/>bassContinuity=chord]
  S --> U[上三声部选音]
  U --> V{换和弦?}
  V -->|是| R[重新落字·允许先前休止的声部进入]
  V -->|否| H[保持]
  R --> C[禁止与主唱半音]
  H --> C
  K --> C
  F --> C
  C --> O[谱面 · 分轨 · 总混]
```

**两个真实空档**

1. 源低音比它托住的和声稀疏得多：《Attention》的 183 个源低音里绝大多数只有
   0.375 拍，照搬后 79 个小节有 47 个小节低音覆盖不足 40%，整段合唱没有底。
2. 「主唱唱得满就不另起女高」这条规则也切断了已经在唱的女高；一小节两个和弦
   的短槽则完全拿不到任务。

| A → B | 四声部齐发 | 和弦音覆盖 | 与主唱半音 |
| --- | --- | --- | --- |
| 《Out of Time》 | 0.784 → 0.784 | 0.819 → **0.829** | 0 → 0 |
| 《空耳》 | 0.700 → **0.714** | 0.820 → **0.843** | 1 → **0** |
| 《Attention》 | 0.750 → 0.750 | 0.824 → **0.835** | 2 → **0** |

低音覆盖率：《Attention》0.39 → **0.60**，《Out of Time》不变。两首带半音撞主唱
的歌都清零了，这是这一轮最实在的一条。

`harmonyTexture`、`sopranoEnsemble`、`bassContinuity` 三项都默认关闭，旧编配逐字节
不变（有测试守着），界面上分别对应「内声部随和弦换字」「女高随合唱入拍」
「低音补满和弦空档」。

## 2026-12-04 · 女高在主唱不换气的小节也进入；指标改用和弦实际音

「女高只答句」还有一个残留：主唱连续短音反复的小节里没有够长的换气空档，
`sopranoResponse` 找不到落点就整小节放弃，合唱恰好在和声最厚的地方变薄。
现在若整小节没有空档，女高在主唱最安静的那处起音进入，音高仍由选音决定，
仍禁止与主唱构成半音。

```mermaid
flowchart TD
  L[主唱本小节音符] --> G{有 ≥ 1/3 小节的空档?}
  G -->|有| A[在主唱换气处进答句]
  G -->|无 · 连续短音| Q[取主唱最安静的一处起音]
  Q --> V[选音: 和弦内音·上三声部不重复·不撞主唱]
  A --> V
  V --> O[谱面 · 分轨 · 总混]
```

| 139 个和弦上（单变量：只切 `harmonyTexture` + `sopranoEnsemble`） | 旧 | 新 |
| --- | --- | --- |
| 四声部齐发 | 0.504 | **0.691** |
| 和弦音覆盖 | 0.729 | **0.797** |
| 上三声部不同音级 | 2.59 | **2.83** |
| 与主唱构成半音 | 0 | **0** |
| 女高演唱拍数 | 209 | **245** |

这一版也纠正了上一版的指标口径：以前用「和弦最低音 + 7 半音」找五音，遇到
`Bb7/Ab` 这类转位和弦会把低音当成根音，五音的读数因此偏低。现在按和弦实际的
音集合统计，转位不再误判。

## 2026-12-04 · 识谱按印刷乐器重组；编配内声部换和弦即换字

这一轮先修正了打分基准本身，再用它做两处改动。**打分基准错的时候，任何“提升”
都可能是自己骗自己**：上一版审计器把低音谱号读成吉他谱号、把吉他谱号读成低音谱号，
所以贝斯和吉他的逐音音高一律算错；它对附点、双附点、斜梁和和弦附点的读法也有四处
偏差。修正后同一份旧上传的「音高+时值」从 0.676 变成 0.914——那 24 个百分点是
审计器的，不是模型的。

```mermaid
flowchart TD
  P[PDF 原谱 · 矢量层] --> S[按开谱小节线切系统]
  S --> N[印刷乐器名 + 括号<br/>每系统一张乐器表]
  N --> O{homr 的谱表分组<br/>与印刷一致?}
  O -->|是| K[保留 homr 整页结果]
  O -->|否 · 合成器/钢琴错配| L[把 homr 的每个物理谱表<br/>取出为时间线]
  L --> M[按印刷括号重组成<br/>每个乐器一个声部]
  M --> E[原 crop 结果另存<br/>*.regrouped.musicxml]
  K --> J[按乐器名跨系统、跨页合并]
  E --> J
  J --> A[逐谱表逐音审计<br/>音高 / 时值 / 休止 / 声部]
  A --> R[渲染谱面 · 回放 · 审阅页]
```

**识谱（homr，18 页，未开文字层）**

| 指标（剔除鼓谱表） | 上一版 | 本轮 |
| --- | --- | --- |
| 小节 | 88 | 88 |
| 声部 | 7 | **10**（四个合成器分开） |
| 逐音音高 | 0.783 | **0.992** |
| 逐音音高+写出时值 | 0.676 | **0.989** |
| 休止符（同谱表逐音） | 0.729 | **0.989** |
| 音符落在印刷乐器上 | 0.921 | **0.999** |

（「休止符」一栏是逐谱表逐音对齐后的结果。按位置半径匹配的旧口径只有 0.36，
因为它要求休止符落在印刷位置半格内，而 homr 的休止符位置是整小节居中，不是
它出声的位置；这个口径不再用于汇报。）

两个来源：一是括号配对只认「下方谱表没有自己的名字」；第 10/13/14/16/17 页的
两条合成器谱表各有隐藏的第二行，括号首尾相接，旧容差把合成器上谱表与钢琴下谱表
配成一对，下面所有乐器顺移一行（第 17 页 151 个印出的音只对上 67 个）。二是
homr 自己在这些页把「合成器+合成器」「合成器+钢琴右手」当键盘，把钢琴左手并进
别的乐器；按印刷括号重组后，同页声部数与印刷一致。

审计器现在按**印刷谱表**、从左到右（和弦低到高）用编辑距离对齐，四类错误分开报：
音高、写出的时值（`<type>`+附点，不看 homr 的 `<duration>`）、休止符、声部归属。
换和弦处仍不评和声，那是编配层的事。

**编配：`harmonyTexture: 'colored'`（默认关闭）**

旧行为里 Alto/Tenor 一个元音跨 57 次换和弦，新和弦的三音、七音根本没响过。
打开后：换和弦时内声部重新落字；换和弦后仍空着的声部从和弦起点进入；任何上声部
都不与主唱构成半音；若该和弦所有上声部音都会撞主唱，这个声部在该和弦上休止。

| 139 个和弦上 | 旧行为 | colored |
| --- | --- | --- |
| 上三声部同时发声 | 0.651 | **0.772** |
| 每和弦上声部不同音级 | 2.60 | **2.73** |
| 三音在场 | 0.763 | **0.810** |
| 七音在场 | 0.682 | **0.812** |
| 五音在场 | 0.509 | 0.438 |
| 与主唱构成半音 | 2 | **0** |

五音下降是有意的：上三声部只有三个位置，三音/七音定义和弦性质，五音可以由低音
承担。这里没有新增源和弦以外的音，也没有把主唱改短或改高来“修”和声。

**导入音色**：homr 不写 `<midi-instrument>`，整份总谱会全部标成大钢琴，编配器的
「推荐主旋律」因此把 96% 单声的合成器排在印刷的 Voice 前面。现在按印刷名选音色，
只覆盖引擎默认值：写明的 `<midi-program>` 与 PDF 鼓件映射仍优先。

**已知未修**：鼓谱表仍被 homr 读成有音高音符（1089 个鼓头的映射已验证，但完整
改写要重建鼓件定义、时值拆分与连梁，半成品比现在更糟）；第 17 页 78 小节起钢琴
右手有几个同音高叠置被读成单音。

## 2026-12-04 · 编配：女高从「只答句」到「补满和声垫」

《Out of Time》全曲编配（groove / solo-satb，139 个和弦）里，女高只在主唱换气处
答句：演唱段有 29% 的拍子空着，四个声部真正同时发声只占和弦的 47.5%，每个和弦
平均只有 3.06 个不同音级，而源和弦平均有 4.24 个，75% 的和弦缺一个音级。

```mermaid
flowchart LR
  C[源和弦 · 印刷和声] --> V{女高能否在此唱?}
  V -->|与主唱半音冲突| A[保持答句 · 让出空拍]
  V -->|主唱换气| A
  V -->|不冲突且和弦音可覆盖| F[女高补满铺底<br/>只取和弦内音]
  A --> R[四声部配声]
  F --> R
  R --> Q[声部不交叉 / 不超音域 / 无半音撞]
  Q --> O[谱面 · 分轨 · 总混]
```

**单变量 A/B（同一 Solo、同一和弦与速度，只切 `sopranoEnsemble`）**

| | 只答句（默认） | 女高补铺底 |
| --- | --- | --- |
| 女高演唱段覆盖 | 0.71 | **0.87** |
| 四声部齐发 | 0.475 | **0.669** |
| 每和弦不同音级 | 3.06 | **3.30** |
| 缺和弦音的和弦比例 | 0.748 | **0.698** |
| 半音相撞（相邻声部） | 0.0 | 0.0 |
| 新增音级落在源和弦内 | — | **33/33（100%）** |

总混响度两版都是 −26.0 dB 平均，差异只在编排。低音在演唱段仍只覆盖 72–75%，
那是 `phraseBass` 有意跟随源低音的节奏（同音反复、留白收束），这一轮没有改动，
也是下一步「再丰富一点」的主要余地。

## 2026-12-04 · 《Out of Time》识谱：按系统重读，按乐器合页

这一页是总谱，每个系统排的乐器不同（第 1 页先是 7 行谱表，再是另一组 7 行；
第 17 页 10 行、第 18 页 4 行）。homr 以页为单位分组谱表，在这种页面上会把
14 行压成一个声部，全曲因此读出 315 小节、每页声部数在 1–8 之间跳动。

```mermaid
flowchart TD
  P[PDF 原谱] --> V{有矢量图层?}
  V -->|是 · 印刷谱| B[读开谱小节线<br/>system_bands]
  B --> G2[按系统切行谱表<br/>system_groups]
  G2 --> S{该页声部数 < 谱表数?}
  S -->|是 · homr 压扁了| C[逐系统裁切<br/>裁到相邻系统中点]
  C --> R[homr 单独识别每个系统]
  R --> M[按印刷乐器名合并<br/>同一乐器跨系统并为一个声部]
  S -->|否 · 已正确| H[保留 homr 整页结果]
  M --> J[按乐器名拼接各页<br/>小节号连续编号]
  H --> J
  V -->|否 · 扫描或照片| H
  J --> T[文字层 / 连音 / 琶音 / 延音线<br/>矢量证据复核]
  T --> E[五线谱 · 回放 · 审阅页]
```

每个裁切都往两行谱表向外留到「与相邻系统的中点」，既容得下加线和符干，
又不会吃进下一个系统；最初的固定 2.6 个间距会切掉上方的加线，单页音高召回
从 0.78 掉到 0.45，改成中点后恢复到 0.78。合并键是「印刷乐器名」，因为同一页
可以有三行同名的 Synth，而谱表槽位在第二页会变号；只按名字或只按槽位都会把
钢琴拆成两个声部，或者把不同乐器并成一个。

**正式上传（homr，18 页，未开文字层）**

| | 改前 | 改后 |
| --- | --- | --- |
| 小节数 | 315 | **88** |
| 每页声部数 | 1–8 | **7 / 7 / 7 …** |
| 声部名 | Voice / Piano | **Flute、Crystal Synthesizer、Electric Piano、Electric Guitar、Electric Bass、Drumset、Voice** |
| 音高多重集召回（同页、同音级计数） | 0.762（315 小节的假小节摊薄） | **0.741**（真实 88 小节） |
| 休止符（一谱表半径内） | 0.743 | 0.731 |

音高召回没有比改前更高，因为改前那 0.762 是把同一批音符摊在 315 个假小节上
算出来的；按真实小节、按页重新计，两者在 0.74–0.76 之间。结构正确（88 小节、
7 个正确乐器名）是这一轮的实际收益，音高读数本身没有改善。

**已知未修**：homr 把 Drumset 写成低音谱号上的有音高音符（B3、A2…），编辑器
因此在鼓轨下又多渲染一条谱表；矢量层本来能给出真实鼓件（`omr_drum_notation`
已有 Audiveris 路径的完整实现），但 homr 路径还没接上。修它需要重建鼓组的
完整定义（声部、连梁、无音高音头），不能只改谱号，否则会把击打写成静音。

矢量参考（`scripts/audit-omr-vector.py`）直接读 PDF 的 SMuFL 符头与休止符，
是这一轮的打分基准：红圈/紫框叠加在渲染页上逐个符头核对过。位置匹配对 homr
不公平（它的点是注意力中心而不是符头中心），所以召回按「一谱表半径」计，
并按页、按音级做多重集对比，避免音符多读反而得分高。

## 2026-12-02 · 从工作台两侧工具箱校订谱面

原曲总谱和阿卡贝拉谱使用相同的编辑工具。每次落谱写入当前文档的撤销历史。固定试听链接继续打开本机原包的独立副本。两侧的工具位置、输入方式与拍号适用范围见[工作台交互地图](./CRESCENDO_INTERACTION_MAP.md#工作台两侧工具箱2026-12-02)。

```mermaid
flowchart LR
  L[写谱 · 选音符、休止或连线] --> S[在选定谱表和拍位写入]
  N[选中谱面音符或可见休止符] --> H[悬停左栏 · 临时重画对应谱行]
  H -->|移开或取消| N
  H -->|确认| S
  N --> W{点开的谱面对象}
  W -->|符头| G[时值、附点、变音、奏法、装饰、琶音或连线]
  W -->|休止符| Q[时值、附点或休止修饰]
  G --> C[第二圈选择具体记号]
  Q --> C
  C --> S
  N -->|时值快捷键| S
  R[谱面标记 · 选歌词、力度或其他记号] --> S
  S --> D[当前源谱或编配版本]
  D --> P[五线谱与 PDF 排版]
  D --> A[谱曲回放 · 奏法、装饰音、琶音、延音、力度、八度与踏板]
  D --> X[便携工程及 MusicXML]
```

## 2026-11-30 · Reopening the same arrangement for listening

The startup check verifies the frontend checkout, its source fingerprint and its backend port.
An audio project can carry a transcription generation. Older audio projects can lack that
field. Coro warns when the source provides evidence of an earlier generation or legacy
engine. A derived arrangement inherits source metadata, so its listening version is
identified separately.

```mermaid
flowchart LR
  link[Local audition link] --> bytes[Read and hash the portable score]
  bytes -->|Matches| doc[Open the requested source or arrangement]
  bytes -->|Mismatch or missing| stop[Show error and offer return to workspace]
  doc --> play[Render the score and play its saved instruments]
  doc --> edits[Edit an isolated copy]
  edits --> save[Save a named copy or export]
```

A listening link selects a specific file and document on this computer.
The normal home page resumes the browser's saved workspace.

## 2026-11-18: locked arrangement excerpts and reproducible comparisons

```mermaid
flowchart LR
  S[Source score and selected tracks] --> G[Arrangement engine]
  V[Explicit voicing variant] --> G
  G --> M[Restore locked measures]
  A[Current arrangement and lock ranges] --> M
  M --> C[Compare new and previous scores at the same beat]
```

Locks use inclusive measure numbers. Every event sounding inside a lock survives
with its complete attack and release. Old and new versions travel together in
the local workspace and portable project. The original audition can be kept as
a separate portable project or library snapshot. On source chant, positive
variant numbers select reproducible alternative upper-voice allocations.

## 2026-11-17: confirm tempo after OMR when the score states none

A printed score without a metronome mark (Kong Er's PDF has none; 65 BPM exists
only in its MIDI) used to open silently at 100 BPM. When the recognized MusicXML
has no `<sound tempo>` or `<per-minute>`, the import dialog now stops at
「识谱完成，请确认速度」: the user enters BPM, or chooses 「稍后再改（暂用 100）」.
A confirmed value replaces the import warning; scores that state a tempo are
unaffected.

Reading printed marks (`♩ = 72`) was built and tested, and is **not shipped**.
On a pre-registered held-out set of 40 EWLD pages, clean exact was 82% (gate
≥ 90%) and simulated photo 12% (gate ≥ 70%). False tempo on 80 unmarked pages was 0.
A browser run also showed the note-glyph classifier fails at the 3,500-px page
size OMR actually uses. Code, fixtures and results are kept locally for a redo
with a development set at production resolution and a fresh confirmation set.

## 2026-11-17: OMR accepts up to 30 pages per job

`MAX_PAGES` 12 → 30 (server and import dialog share the value; the dialog
constant mirrors `server/omr.py`). The review-data crop pass now scales its
timeout with page count; recognition already allowed 120 s + 90 s per page.
Measured: Kong Er, all 19 pages in one homr job, 71.6 s, 70 bars, 268 lyric
syllables, review data for 19 pages, imported in the browser with
「原谱对照 · 19 页」. Previously it needed two jobs that could not be stitched.

## 2026-11-17: source chant as an opt-in engine in the arrange dialog

Bobby asked for the personal-computer source-chant / full-song path to be
reachable from 「生成阿卡贝拉」 as an experiment, with the default unchanged.

```mermaid
flowchart LR
  D[Arrange dialog: Solo + SATB] -->|默认编配, engine unset| V2[arrangeV2 unchanged]
  D -->|源谱吟唱 实验| S[arrangeV2 scaffold: Solo and parts]
  SRC[Selected source accompaniment parts or grand-staff staves] --> C[createSourceChant: vocal-core, arpeggio recovery, whole song]
  S --> C
  C --> R[Report: sources, anchors, breaths, silent bars, acceptance scope]
```

- `ArrangementOptions.engine` (`'v2' | 'source-chant'`), `accompanimentIds` and
  `bassPartId` are optional; unset keeps the previous path bit for bit.
- The dialog lists accompaniment candidates (a grand-staff part is offered per
  staff; duplicate MIDI track names get a track number). Default: keyboard parts,
  lowest one as bass. A score with no accompaniment refuses rather than inventing
  harmony.
- Configuration matches the full-song candidate (`harmony: 'vocal-core'`,
  `recoverInstrumentalArpeggios`), generated for every bar in one pass. It does
  not lock or reproduce the private accepted snapshot, so its 13–20 / 21–28 /
  45–52 bars are regenerated, not copied. Form cutdowns are not wired.
- Checked: Solo identical to the default engine; Kong Er MIDI generates in about
  55 ms, 160 harmony arrivals, one silent bar reported; dialog, score and playback
  checked in a browser. Listening acceptance is still Bobby's.

## 2026-11-17: personal-computer integration

PR [#59](https://github.com/zzzhhn/coro-workbench/pull/59) consolidates the current
layered work at Bobby's request; its merge status supersedes historical
"unmerged" notes below. Rejected divergent experiments #52/#53 and the
work-computer OMR/editor PRs remain outside this integration. Default
`arrangeV2` still uses its existing path. Source chant, frozen-window repairs,
full-song support and form cutdowns remain explicit candidate APIs; merging
them does not wire private audition output into the ordinary generation flow.
Listening acceptance remains limited to the documented excerpts. Private
source assets, comparison pages and audio are not shipped by this PR.

## 2026-11-17: interlude form before note-level arrangement

The full-song candidate inherited the source interlude's length. A separate,
opt-in form layer now proposes internal lead-free cutdowns, keeping entry/return
material, pickups and protected excerpts. It compares sustained-note crossings
and voice motion at the splice; those costs do not imply musical approval.

```mermaid
flowchart LR
  S[Reliable score and frozen excerpts] --> F[Choose vocal form and retained source spans]
  F --> M[Source-to-arrangement timeline map]
  M --> H[Source harmony and singable SATB]
  H --> G[Protect content and inspect seams]
  G --> A[Original-length vs compact-form auditions]
  A --> U[Listening decision]
```

This A/B applies `arrangementForm.ts` to the previous score without rerunning
harmony or voicing, isolating form length. Source bars 39–42 are omitted by the
generic proposal, producing 66 bars from 70; Solo content and approved excerpts
are unchanged under the time map. Private review supports the interlude with
context and the whole song, piano and sampled choir. Formal defaults are not
changed. See [research, scope and acceptance](INTERLUDE_FORM.md).

## 2026-11-16: accepted excerpt baseline, full-song candidate

Bobby accepted the final two-beat repair and requested expansion. Preserve
`eea5cd8` and its private score as the accepted **excerpt** baseline. The accepted
scope is 13–20, 21–28 and 45–52, not the entire archived score outside those spans.

```mermaid
flowchart LR
  B[Accepted score snapshot and hashes] --> L[Lock approved spans and whole Solo]
  S[Reliable original accompaniment] --> H[Harmony arrivals and limited arpeggio evidence]
  H --> V[Vocal-core SATB with frozen boundary context]
  L --> V
  V --> C[Generate only complement of locked spans]
  C --> E[Exact frozen-note and ensemble checks]
  E --> R[Full-song piano and sampled choir comparisons]
  R --> U[Section-by-section listening review]
```

Full-song audition covers 70 source-score measures. Opt-in
`recoverInstrumentalArpeggios` recovers complete, continuous, monotonic source
arpeggios when no explicit block arrival exists; scalar runs are excluded.
This can replace a stale upper structure inherited at a bass-only arrival.
An exposed octave unison stays unison instead of acquiring invented chord tones.
`joinWindowEdges: false` preserves frozen note objects exactly while retaining
common-tone joins inside newly generated regions.

Private review: `tests/private-full-song-review.html`. Baseline manifest and
artifact hashes live in `output/arranger-full-song/`; public source contains no
private score. A is original piano + Solo; B is the prior snapshot (only its
locked excerpts are accepted); C is the full candidate. B/C use identical timbre
choices and full-song loudness normalization. Production defaults and merge
remain unchanged until a separate adoption decision.

The review defaults to **whole song, measures 1–70**, with continuous playback,
eight section choices and two-measure score paging. Piano and sampled choir
share the same notes. A final octave-unison release within one eighth beat of
the barline may close at the barline in the new arrangement; source notes and
all frozen excerpt note objects remain untouched.

## 2026-11-16: two-beat repair with frozen boundary voices

Bobby now reports that the three audition excerpts are essentially satisfactory
except bar 17 beats 3 and 4. Preserve `d99644a` and its private audio as the
user-reviewed baseline. This is acceptance of those excerpts, not the full song.

```mermaid
flowchart LR
  S[Reliable source and context bars] --> H[Source harmonic arrivals]
  H --> B[Distinguish continuing pedal from independent new bass]
  B --> V[Vocal-core reduction and Solo-aware SATB]
  F[Frozen voices before and after selection] --> V
  V --> W[Replace only selected beat window]
  W --> A[Old/new scores and matched piano or choir audio]
  A --> U[User listening approval pending for two beats]
```

In `vocal-core`, a lone high left-hand arrival no longer inherits the old bass
solely because of register. Retention needs a continuing written pedal or a
left-hand chord block; a bass ending at the arrival is not a continuing pedal.
Legacy `sustained-bass` remains reproducible. This remains a role heuristic.

Optional `editWindow` uses full context for harmonic analysis but replaces only
the selected beats. Frozen incoming/outgoing pitches constrain voicing; common
tones can join at the boundary while an existing reattack outside it survives.
The current private audition selects beats 66 to 68; no song or bar rule exists
inside the shared algorithm. The other reviewed excerpts are not regenerated.

Private page: `tests/private-held-note-review.html`. New piano/choir mixes and
SATB stems are normalized to −23 LUFS. No production default or merge.
See [the arranging method](ACAPPELLA_ARRANGING_METHOD.md) for lessons, counterexamples,
scope of acceptance, and the distinction between bass-relative heuristics and
actual root/function analysis.

## 2026-11-16: quiet vocal-core audition, frozen earlier excerpts

Bobby reported relative improvement in 13–28 but rejected 47–48, while confirming
that source piano A is normal there. New opt-in `harmony: 'vocal-core'` changes
only the later verse. It does not replace the accepted input with inferred chords.

```mermaid
flowchart LR
  SCORE[Selected reliable accompaniment] -.-> ROLES[Existing bass and upper-structure separation]
  ROLES -.-> CORE[Supported third and seventh or suspension before piano extensions]
  CORE -.-> REGISTER[Legal SATB voicings using the same retained pitch classes]
  SOLO[Unchanged Solo dwell notes] -.-> REGISTER
  REGISTER -.-> PHRASE[Bounded joint register search across the excerpt]
  PHRASE -.-> HOLD[Common-tone continuity and existing rests]
  HOLD -.-> REVIEW[Previous / candidate with synchronized piano or choir sampling]
```

A ninth is optional only when a third plus fifth/seventh, or a suspension/altered
fifth plus seventh, remains. A thirteenth is optional when the third and seventh
remain. Sixth chords without sevenths and unsupported sparse harmony stay intact.
All reductions are logged. These are bass-relative quiet-chant heuristics, not
complete inversion analysis or a universal ban on extensions and dissonance.

`sourceTransfer.ts` can use `melodyPartId` for octave allocation. Repeated attacks
contribute to pitch dwell; fleeting turns do not drive register changes. Sustained
minor-second/minor-ninth conflicts are minimized before movement when the same
chord permits alternatives. A 32-path beam compares the complete selected span;
the historical path retains width-one behavior when melody awareness is absent.
No Solo pitches or retained harmonic pitch classes are rewritten by this search.

Private entry: `tests/private-vocal-core-review.html`, artifacts in
`output/arranger-vocal-core/`. A remains source piano; B/C switch together between
piano and choir samples, with two-bar preview and normalized mix/stem files.
13–28, Solo, ensemble and everything outside 45–52 remain exact. Choir sampling
is not real sung articulation. Musical acceptance remains pending; no merge or
production-default change is authorized by this audition.

## 2026-11-16: legato source-chant diagnostic candidate

Bobby confirmed that A (source piano plus Solo) sounds normal and B/C do not.
The shared beat-pulse candidate below was rejected: stable backing does not mean
all four voices rearticulate together. New opt-in `harmony: 'sustained-bass'`
keeps the existing legato path instead of enabling `phrase-pulse`.

```mermaid
flowchart LR
  SOURCE[Selected reliable piano staves] -.-> ROLES[Low foundation vs left-hand upper comping]
  ROLES -.-> REDUCE[Source third and seventh or suspension before extra colors]
  REDUCE -.-> SATB[Existing SATB allocation]
  SATB -.-> HOLD[Join same pitches; retain source rests and breath budget]
  HOLD -.-> REVIEW[Source piano / rejected pulse / legato candidate]
```

Two reproducible reduction defects were found: high left-hand comping could
replace the bass foundation, and a register-dependent upper-triad preference
could remove a source seventh. The candidate logs comping decisions and all
capacity omissions. An octave-down confirmation on the next beat protects a
real high-register bass approach. Four-or-fewer pitch classes remain intact;
no new pitch classes are supplied. Bass-relative guide-tone priority is a
bounded heuristic, not complete root/inversion recognition.

Private entry: `tests/private-legato-review.html`; output in `output/arranger-legato/`.
Only verses 13–20 and 45–52 change. Solo, ensemble, approved 21–28 and all other
notes remain exact. Original and old auditions remain available. Ten new mix/stem
clips use piano backgrounds at −23 LUFS. Actual engraving is reviewed separately
from tests; there is no direct auditory acceptance. Defaults remain unchanged,
and the arranging branch must not be merged until Bobby accepts it.

## 2026-11-16: phrase-stable chant audition (subsequently rejected)

The previous source chant still varied rhythm too often. New opt-in
`rhythm: 'phrase-pulse'` adds `phraseChant.ts` between harmonic reduction and
SATB allocation. It chooses a shared pulse over at least four measures, based
on the whole-beat harmonic arrivals of that block. Source harmony and bass
arrivals remain unchanged; a real off-grid change is an explicit exception.

```mermaid
flowchart LR
  SOURCE[Selected reliable accompaniment] -.-> HARMONY[Existing source harmony reduction]
  HARMONY -.-> BLOCK[Four-or-more-bar pulse and breath contract]
  BLOCK -.-> VOICES[Same SATB ranges and source-supported pitches]
  VOICES -.-> REVIEW[Original / previous chant / stable pulse audition]
  REFERENCES[Development score study] -.-> POLICY[Role persistence and bounded exceptions]
  POLICY -.-> BLOCK
  HOLDOUT[Unread holdout scores] -.-> LATER[Future independent evaluation]
```

A pulse can be one bar, half a bar, or one beat, selected from source constraints;
there is no borrowed reference-song cell. Common tones now rearticulate on the
same clock. Breathing repeats at a tempo-dependent interval; it never deletes
an entire short harmonic arrival. Source silence overrides the pulse. This is a
quiet chant policy, not a general arrangement model or a musical acceptance claim.
It may sound too regular; more repeated notes is an intentional tradeoff to test.

Private entry: `tests/private-phrase-chant-review.html`; artifacts in
`output/arranger-phrase-chant/`. Only the two verse excerpts change; Solo, ensemble,
approved 21–28 and all old auditions stay intact. Production defaults and PRs
remain unchanged. Study scope and curriculum: [audition learning](ARRANGEMENT_AUDITION_LEARNINGS.md).

## 2026-11-16: source harmony chant, not piano-note transfer

Bobby rejected literal transfer of piano figures into all four voices. The new
opt-in `sourceChant.ts` separates harmonic arrivals from instrumental events.
It uses the explicitly selected accompaniment/bass staves and the previous MIDI
notation preprocessing. Solo never supplies replacement harmony.

```mermaid
flowchart LR
  SOURCE[Selected reliable accompaniment staves] -.-> ARRIVALS[Block chord arrivals and structural bass arrivals]
  ARRIVALS -.-> HOLD[Hold through single-note fills and repeated pulses]
  HOLD -.-> REDUCE[Source-supported upper structure plus actual bass]
  REDUCE -.-> SATB[Comfort-range octave allocation and common-tone continuity]
  SOLO[Unchanged Solo pickups] -.-> BREATH[Safe breath placement]
  SATB -.-> BREATH
  BREATH -.-> REVIEW[Original piano / literal transfer / simple chant]
```

New sustained blocks and on-beat bass landmarks can change harmony; a single-note
fill or octave-up bass figure does not automatically do so. Repeated pulses that
omit a member preserve the previous source harmony. This is an explicit reduction
heuristic, not proven chord/function recognition. Above four pitch classes, prefer
a triad already present in the upper structure plus bass, with a preference against
extra seconds above bass when alternatives exist. Log all omitted colors; do not
invent pitches or call the result an exact copy of every original chord color.

SATB ranges for this audition are E4–E5, A3–A4, D3–E4, E2–G3. Common tones can
continue, but source silence and breaths break them. A Solo pickup after a gap can
lead into a shared downbeat restart. Continuous humming has a two-measure breath
budget; placement must leave a genuine short harmonic event audible, rather than
erase it with a rest. There are no note-count quotas or song/bar-specific rules.

Only the two verse excerpts change. Solo, ensemble and accepted excerpt remain
exact. Private review: `tests/private-source-chant-review.html`. Formal defaults,
old candidates and unmerged arranging PRs are unchanged; Bobby listening pending.

## 2026-11-16: literal source accompaniment transfer audition

Bobby rejected the harmonic-interpretation audition. PR #58 remains unmerged.
The new opt-in `sourceTransfer.ts` bypasses chord naming and `jointVoicing`.
Selected accompaniment staves, not Solo or generated backgrounds, supply every
pitch class. Actual note starts and releases delimit the source sonorities.

```mermaid
flowchart LR
  SCORE[Explicitly selected reliable accompaniment staves] -.-> EVENTS[Actual sounding notes and bass]
  EVENTS -.-> FOUR[Keep all pitch classes up to four; disclose capacity omissions]
  FOUR -.-> RANGE[Octave allocation into SATB ranges]
  RANGE -.-> OUT[Source-faithful candidate with note provenance]
  SCORE -.-> REF[Original piano playback]
  OUT -.-> REVIEW[Original / rejected previous / direct transfer audition]
  REF -.-> REVIEW
```

The actual lowest sounding source pitch class stays in Bass. All source pitch
classes are required when there are at most four. With more than four, retain
the lowest pitch and the highest remaining distinct classes; explicitly report
omissions. This is a deterministic capacity reduction, not harmonic importance
analysis. Motion/register preferences can choose octaves but cannot add tones.
No extension through source silence, no invented breaths, no Solo-led correction.
Source figures and reattacks remain; this is not yet a complete vocal arrangement.
An optional, logged preprocessing step makes tightly staggered ascending,
overlapping MIDI rolled chords simultaneous. It is an inference, not literal
timing preservation, and is off by default.

Another default-off, logged reduction recognizes isolated very short on-beat
MIDI attacks immediately followed by a sustained event as possible performed
grace notes. It omits that ornament only from the backing reduction and moves the
main event to the beat. It does not remove short runs. Original playback retains
all ornaments; this inference still needs listening review.

Private audition enables both MIDI notation options, retains Solo and the approved excerpt,
and changes only the two verse excerpts. A is original piano plus the same Solo;
B is the rejected interpretation; C is direct allocation. Production default is
unchanged. Private entry: `tests/private-source-transfer-review.html`.

## 2026-11-16: explicit harmonic interpretation before chant voicing

Bobby still rejects the harmony in the previous candidates. `harmonicPlan.ts` is
an opt-in interpretation layer, not another accepted arranging baseline. It keeps
root distinct from bass, enumerates a bounded tonal chord vocabulary, and reports
core tones, optional colors, excluded tones, alternative interpretations and review
reasons. A named candidate does not establish musical correctness.

```mermaid
flowchart LR
  NOTES[Source accompaniment attacks and bass] -.-> OBS[Reobserve actual notes on beats]
  SOLO[Unchanged stable Solo evidence] -.-> CAND[Supported root and quality candidates]
  OBS -.-> CAND
  CAND -.-> PATH[Sequence selection with continuity and root motion]
  PATH -.-> CORE[Explicit core and bass contract]
  CORE -.-> SATB[Joint SATB voicing with existing register and breath settings]
  PATH -.-> REVIEW[Expose ambiguity and unsupported regions]
  SATB -.-> AB[Old chant / prior candidate / interpreted candidate]
  REVIEW -.-> AB
```

The source adapter can retain dyads for interpretation instead of discarding them.
It no longer treats all notes later in a held guide as available at its start.
Only one missing core tone may be inferred from an adjacent same-bass candidate,
with no conflicting new evidence and no chain of inherited omissions. Optional
colors are not carried by that rule. Such inferences remain review items. Possible
passing/neighbor/suspension labels are local timing heuristics, not verified voice
analysis. Ambiguous choices use a bounded dynamic-programming path, not a trained
harmonic model or globally complete tonal analysis.

The voicer must retain the interpreted core when all four backing voices sound;
range/smoothness scores cannot trade it away. Unsupported regions retain the prior
candidate with explicit review evidence rather than becoming artificial silence.
The two verse excerpts are regenerated. Solo, ensemble, and accepted excerpt are
unchanged; defaults remain legacy. Private review: `tests/private-harmonic-plan-review.html`.

## 2026-11-16: chant structure, Solo pickups and register audition

Bobby reports that simple chant is substantially better, but identifies remaining
harmonic, phrase-boundary and register problems. This is partial acceptance only.
Two opt-in comparisons retain the previous chant: B adds source-structure costs and
Solo-informed breaths; C additionally changes register preferences. Production
defaults and the accepted excerpt are unchanged. This does not demonstrate that
the new algorithm would regenerate the accepted excerpt equally well.

```mermaid
flowchart LR
  SOURCE[Reliable source notes and actual bass] -.-> STRUCTURE[Prefer supported upper structure over redundant doubling]
  SOLO[Unchanged Solo rests and pickups] -.-> BREATH[Background release and rearticulation]
  STRUCTURE -.-> VOICING[Joint SATB voicing]
  BREATH -.-> VOICING
  REGISTER[Optional register preference] -.-> VOICING
  VOICING -.-> REVIEW[A previous chant / B structure and phrasing / C register]
  REVIEW -.-> LISTEN[Matched piano mix and individual stems; Bobby acceptance]
```

The structure option never adds a pitch absent from source harmony. It penalizes
redundant bass/upper doubling, retains supported third/seventh intervals relative
to the actual bass, and favors a supported upper triad. These are soft heuristics,
not a definitive chord analysis, especially with inversions or ambiguous palettes.
Solo gaps of at least half a beat can release the background; a late pickup can
lead into a shared beat restart instead of an automatic common-tone tie.

Private entry: `tests/private-chant-refine-review.html` on existing 5174. Twenty
new piano mix/stem clips are matched to −23 LUFS (maximum deviation 0.03 LU).
Both rewritten excerpts were visually reviewed in B and C. Default replay, Solo
and untouched regions match their saved baseline. Twenty focused tests and
TypeScript pass. Audio playback validation is not listening acceptance.

## 2026-11-16: plain chord chant, following rejection of melodic backgrounds

Bobby rejected the rebuild: repeated verse melodies received unnecessarily complex
background lines. `chordChant.ts` is a deliberately simpler opt-in path. It bypasses
foundation/motif/dialogue planning entirely, sustains source-supported harmony with
Hmm, and uses joint voicing only to connect those sustained voices. Source events
shorter than one beat are omitted from this reduction, leaving explicit gaps;
continuous regions have a shared half-beat breath after at most two bars. This is
a limited harmonic chant candidate, not a claim of skilled full-song arranging.

```mermaid
flowchart LR
  SCORE[Reliable source accompaniment] -.-> HARMONY[Supported sustained harmony and bass]
  HARMONY -.-> HOLD[Shared sustained Hmm regions with breath gaps]
  HOLD -.-> VOICE[Joint SATB voice leading; no melodic dialogue]
  SOLO[Unchanged Solo] -.-> VOICE
  VOICE -.-> REVIEW[Piano mix and individual stems; Bobby listening]
  OLD[Approved passage and rejected candidates preserved] -.-> REVIEW
```

The voicer starts independently of prior experimental background notes. Identical
source/Solo passages at different locations produce the same chant; this is not a
fuzzy repeated-section detector. Actual accompaniment differences can change voicing.
Only the two rejected verse excerpts are regenerated; the accepted excerpt, Solo
and ensemble are unchanged. No song title, bar-specific notes or reference template
enters the algorithm. Source extraction and joint-voicing heuristics still apply.

Private entry: `tests/private-chant-review.html`, existing 5174 service. A is the
partially accepted original, B the rejected rebuild, C plain chant. Ten new mix/stem
clips use piano backing and static-gain loudness matching. All 16 rewritten bars
were visually inspected. Eighteen focused tests and TypeScript pass; these do not
constitute listening acceptance. Production defaults are unchanged.

## 2026-11-16: rebuild from the partially accepted joint-voicing implementation

Bobby rejected the subsequent anchor/structural-voicing experiments (#52/#53).
This branch starts at `15e1a5b`, not those experiments. Replaying the original
joint-voicing implementation against the saved input reproduces its parts exactly.
The accepted bars 21 to 28 are frozen in the private audition; this is preservation,
not evidence that the new algorithm passes that region. Only 13 to 20 and 45 to 52
are regenerated. Solo and ensemble remain identical.

```mermaid
flowchart LR
  INPUT[Reliable accompaniment score] -.-> SOURCE[Shared sounding notes and actual low-register arrivals]
  SOURCE -.-> CONTEXT[Explicit pitch palettes and bass with source note IDs]
  CONTEXT -.-> FOUNDATION[Background foundation and phrase tasks]
  SOLO[Unchanged Solo] -.-> DIALOGUE[Accepted conversation and motif mechanism]
  FOUNDATION -.-> DIALOGUE
  CONTEXT -.-> DIALOGUE
  DIALOGUE -.-> JOINT[Accepted joint SATB beam search]
  CONTEXT -.-> JOINT
  JOINT -.-> REVIEW[New rewritten excerpts: score, piano mix and stems]
  FROZEN[Approved excerpt and rejected candidates preserved] -.-> REVIEW
  REVIEW -.-> HUMAN[Bobby listening; no default rollout yet]
```

`sourceHarmony.ts` reduces a voiced accompaniment, without completing guessed
chord names with unheard thirds. Rolled arrivals and held common tones contribute;
Solo ornaments do not. `sourceArrangement.ts` supplies the same context to the
foundation, dialogue planner and joint realization. Previously, an override could
reach pitch selection while foundation planning still read old project chords.
All rewritten excerpts use the accepted conversation path; section labels no longer
raise the background register through `lift`. The joint voicer's default path and
weights remain unchanged. With explicit source palettes it skips guessed-scale
passing tones and root-relative third/seventh completion.

This is an opt-in experimental composition path. It changes background pitches and
rhythms; it is not a pitch-only A/B. The half-beat arrival grid, chordal-part selection,
low-register heuristic and two-bar maximum context are limitations, not general
musical truth. Unvoiced regions can remain evidence gaps. The implementation is
oriented to reliable block/rolled accompaniment; it does not replace audio inference.
No reference arrangement, song title or bar-specific pitch rule enters generation.

Private review: `tests/private-rebuild-review.html` on the existing 5174 server.
A is the version containing the approved passage, B the rejected anchor experiment,
C the rebuild. C's protected passage reuses A's score notes and audio exactly.
Ten newly rendered piano clips (mix plus SATB for each rewritten excerpt) use static
gain to -23 LUFS, measured within 0.02 LU. Solo timbre, tempo and mix settings stay
fixed. Stem normalization is independent and does not represent mix balance.
All 16 rewritten bars were visually inspected in-browser; 25 relevant tests and
TypeScript pass. No direct listening acceptance is claimed. Private input, rendered
scores, clips, feedback, provenance and scripts remain local, never in Git.

## 2026-11-16: listening feedback and selectable background audition timbre

Bobby gave positive listening feedback on joint-voicing bars 21 to 28, but rejected
17/18 and all of 45 to 52. This is partial acceptance, not whole-arrangement quality.
See [audition learnings](ARRANGEMENT_AUDITION_LEARNINGS.md) for observations,
counterexamples and the next harmonic-segmentation hypothesis.

This iteration changes timbre only. `auditionTimbre.ts` builds a non-mutating
playback view: vocal harmony/bass defaults to piano, with an original-timbre option.
Musical Solo, source instruments and percussion remain unchanged. The App uses the
view for score playback, sample priming and note audition; written instruments and
exports retain the project data. Transport controls pause before changing timbre.

```mermaid
flowchart LR
  SCORE[Unchanged written score] --> VIEW[Playback view: piano backing or original]
  VIEW --> ENGINE[Existing PlaybackEngine and audio renderer]
  SCORE --> EXPORT[Unchanged score and export instrumentation]
  ENGINE --> COMPARE[Same timbre for all compared versions]
```

The private joint review defaults to piano and retains the original audio option.
Forty-five new piano clips use static gain to -23 LUFS within 0.04 LU; all forty-five
original clips and score hashes are unchanged. Eight playback/timbre tests and the
TypeScript check pass. Production TransportBar was exercised in an isolated browser
harness at desktop and narrow width; this does not claim a production deployment.
The new App playback control is on the audition branch, not canonical main.

## 2026-11-16: isolated joint-voicing audition

The next controlled layer realizes the four background voices together, using the
previous harmonic hypotheses and rhythmic gestures. `jointVoicing.ts` performs a
bounded beam search over simultaneous sounding notes, with whole-duration costs for
spacing, close dissonance, missing chord identity and Solo collision. Bass arrivals
follow the supplied root or slash bass; short prepared/resolved connections remain
possible. Existing contours and smooth transitions are soft preferences.

```mermaid
flowchart LR
  OLD[Previous harmonic candidate and background gestures] -.-> JOINT[Joint SATB search over sounding intervals]
  SOLO[Fixed Solo and Solo silence] -.-> JOINT
  JOINT -.-> HOLD[Retune at new chord starts only; rejoin unchanged common tones]
  HOLD -.-> REVIEW[Three unchanged excerpt ranges; previous versions retained]
  REVIEW -.-> MEDIA[Score inspection plus matched mix and S A T B audio]
  MEDIA -.-> HUMAN[Bobby listens for benefit and regression]
```

Solo, ensemble, chord hypotheses, tempo, samples, mix settings and sounding coverage
remain unchanged. Background pitches may change; a held note may turn at a new chord
start, but an annotation ending without a new chord is not permission to reset its
pitch. Common-tone pieces are rejoined. No song, bar or reference-score exceptions
are embedded in the solver. Only bars 13 to 20, 21 to 28 and 45 to 52 are auditioned.

The reported bars 27/28 illustrate the defect: the previous bass held D through an
Am9 segment, while an upper neighbor introduced Bb. The candidate moves the bass to
A at the supplied Am9 boundary and removes the unsupported chromatic neighbor.
This is a structural diagnosis, not proof that the inherited harmony or arrangement
is musically correct. Bars 21/22 have five changed background events and require an
explicit regression listen; they are not hard-coded or claimed preserved in quality.

Private review: `tests/private-joint-review.html` on port 5174. It retains the earlier
dialogue and previous harmonic versions, offers mixes and each background voice,
and displays source-score images. Fifteen new clips and thirty unchanged old clips
measure -23 LUFS within 0.03 LU. Stem normalization is independent and does not
represent full-mix balance. The 24 candidate bars were visually inspected; 76 related
tests and TypeScript checking passed. Listening acceptance remains Bobby's task.

This is an isolated heuristic candidate, not the production default. Harmony remains
unverified; original rhythmic gestures and sample articulation still limit quality.
Nine previously read reference arrangements remain development material, not holdout.

## 2026-11-15: isolated harmonic-evidence audition

Bobby reported that the dialogue candidate was pleasant around bars 21 and 22 but
inconsistent elsewhere. The first controlled experiment changes harmonic evidence
only. It does not claim that the entire arrangement is improved or accepted.

`harmonyEvidence.ts` excludes the selected Solo and percussion, integrates the
accompaniment's sounding pitch classes and lowest notes, and pools broken-chord
members across segments. Its hypotheses include sixths, added ninths and ninths,
with possible inversions. A bounded approximate segment search penalizes unsupported
changes; actual silent evidence gaps remain unassigned. This is rule-based harmonic
analysis, not a trained model or a calibrated confidence estimate. Per-beat alternatives
are diagnostics, not the same objective as the pooled segment decision.

```mermaid
flowchart LR
  INPUT[Fixed reliable score] -.-> BACKING[Accompaniment evidence excluding Solo]
  BACKING -.-> HARMONY[Segment-level harmonic hypotheses and review reasons]
  OLD[Previous background schedule and pitch search] -.-> REALIZE[Same realizer with explicit harmonic context]
  HARMONY -.-> REALIZE
  REALIZE -.-> COMPARE[Previous dialogue versus harmonic candidate]
  REF[Original score image and MIDI playback] -.-> COMPARE
  COMPARE -.-> LISTEN[Matched mixes and S A T B stems]
  LISTEN -.-> BOBBY[Bobby judges benefit and regression before promotion]
```

`createMelodicDialogue` accepts an optional harmonic context without changing its
schedule, seed material or default behavior. The experiment preserves Solo, ensemble,
all attacks, durations, syllables, velocities, tempo, samples and mix. Only background
pitches and displayed harmonic hypotheses change inside bars 13 to 20, 21 to 28 and
45 to 52. Bars 21 and 22 are a regression case, not a song-specific exception.
All other notes retain the previous candidate. No reference arrangement is read by
the generator; the nine studied arrangements remain development material.

Private review: `tests/private-harmony-review.html` on port 5174. It offers the
original hand-transcribed score's MIDI playback, unchanged previous dialogue and new
candidate, with expandable source-score images. The reference uses its original
instrumentation and is not the equal-timbre arrangement A/B. Eighteen new audio files
and fifteen unchanged previous files are available: all 33 measure -23 LUFS within
0.01 LU. Stem gains are independent diagnostic gains, not the full-mix balance.

The 24 candidate bars were visually inspected. Sixty-nine related synthetic tests
and TypeScript checking passed; private assertions verify exact Solo, schedule and
outside-span notes, plus hashes of retained audio. These checks do not establish
harmonic correctness, singability or hearing acceptance.

Known limitation: the fixed sequential pitch search can still choose an unsuitable
bass or keep a long note across a harmony change. A better chord hypothesis does not
guarantee that the generated vertical voicing realizes it. Joint voice realization,
whole-duration dissonance handling and phrase-level musical judgment remain later,
separate layers. The default production generator is unchanged.

## 2026-11-15: melodic dialogue audition and vocal tenor clef

Bobby found the bounded ensemble sketches still sounded like chord padding. This
revision remains an audition, not an accepted or production arrangement. Solo and
Solo+SATB stay fixed; flexible divisions such as SSATTB are a future requirement,
not a reason to silently change this comparison's ensemble.

`melodicDialogue.ts` extracts one short moving cell from stable Solo notes, retains
its rhythmic/contour identity across phrase windows, and assigns statement,
imitation or contrary answer, phrase-end Solo harmony and harmonic support to
different singers. Bass connects actual harmonic destinations. Horizontal pitch
search balances contour with range, chord context, collisions and voice ordering;
chromatic connections need evidence in the input melody or current chord. The
composed Solo harmony is not a transcription of original backing vocals.

```mermaid
flowchart LR
  INPUT[Fixed Solo, SATB, harmony and mix] -.-> CELL[Input-derived melodic cell]
  INPUT -.-> PHRASE[Breaths and short phrase windows]
  CELL -.-> TASK[Statement, answer, Solo harmony and support]
  PHRASE -.-> TASK
  TASK -.-> LINES[Horizontal pitch realization with harmonic context]
  LINES -.-> SCORE[Inspect actual scores, including vocal tenor clef]
  SCORE -.-> AB[Old v2, previous sketch and new short candidate]
  AB -.-> LISTEN[Matched mix and separate S A T B auditions]
  LISTEN -.-> BOBBY[Bobby judges melodic identity and ensemble interaction]
```

Only bars 13 to 20, 21 to 28 and 45 to 52 are rewritten. All other bars remain the
previous candidate. The private review page retains existing audio unchanged and
adds 15 new renders. Each excerpt offers a full mix and four background stems.
Post-render normalization uses static gain to the same -23 LUFS target; individually
normalized stems are diagnostic, not the balance heard in the full mix.

Reference study revisited development scores for imitative handoff, moving inner
parts and distinct bass arrivals. No reference notes enter generation. All nine
already-read scores remain development material, not an unseen holdout set.
The 24 newly arranged bars were visually inspected. Automated checks protect Solo,
outside-span notes, ensemble and octave semantics; listening approval remains Bobby's.

The separate tenor correction adds `treble8`: ABC displays the written octave and
compensates playback; MusicXML keeps sounding pitches with clef-octave-change -1;
MIDI stays unchanged. New arrangeV2 tenor parts use this clef. Existing projects can
select it in the inspector, without forced migration of saved notes.

Limitations: source harmony is inherited and unverified; phonetic playback uses
choir samples; role scheduling and motif development remain rule-based and may
still feel repetitive. No claim of learned arrangement competence or listening
acceptance. The default arrangement algorithm is unchanged apart from tenor clef.

## 2026-11-15: bounded ensemble sketches after continuity rejection

Bobby rejected the continuity candidate: some singers had no meaningful contribution
for long stretches. Its Alto had only 12 notes. Tests and the earlier score inspection
did not establish musical acceptance. Do not promote that candidate as an accepted baseline.

`ensembleSketch.ts` is an audition-only, bounded rewrite of an existing Solo+SATB
project. Three explicit musical intentions (flow, conversation, lift) guide group
gestures from harmonic arrivals and Solo phrase evidence. A joint voicing search
considers horizontal movement, spacing, pitch-class coverage and Solo collisions.
Common tones can continue; phrase-end gaps can release the group. There is no
per-singer attendance quota, song-name dispatch or reference-note input.

```mermaid
flowchart LR
  INPUT[Fixed Solo + SATB, harmony and mix] -.-> INTENT[Human-selected short-span intention]
  INTENT -.-> GROUP[Harmonic arrivals and phrase-based group gestures]
  GROUP -.-> VOICE[Joint voicing and horizontal line search]
  VOICE -.-> SCORE[Score inspection and revision]
  SCORE -.-> AUDIO[Matched full mixes and individual background auditions]
  AUDIO -.-> BOBBY[Bobby judges musical benefit before expansion]
```

The experiment retains old v2 and rejected continuity output. It changes background
pitches, rhythms and syllable allocation together as a musical-sketch layer; this is
not a rhythm-only ablation. Solo, ensemble, source harmony, tempo, samples and part
mix stay fixed. Only three eight-bar spans are newly arranged. Other bars in the
private project remain the rejected candidate, not a new complete arrangement.

Five synthetic tests and TypeScript checking passed. The 24 excerpt bars were
visually inspected in the actual review page; the first draft's missing cadence
breaths were revised and rerendered. The private audition has 45 selections:
43 non-silent clips at -23 LUFS within 0.03 LU and two explicitly marked silent old
stems. Same renderer as earlier comparisons; normalization applies static gain
after that shared rendering chain. Individual stems are normalized for diagnosis,
not to represent their level inside the mix. No direct hearing acceptance is claimed.

Limitations: high-level intentions are manually selected, source harmony is inherited
and unverified, flow remains simple, phonetic playback uses choir samples, and
motivic development is still rudimentary. The production generator is unchanged.

## 2026-11-15: cross-phrase background continuity (personal-computer candidate, subsequently rejected)

One rhythm/participation layer, after the earlier phrase candidate. The default
Solo+SATB generator remains unchanged until Bobby reviews the audition.

```mermaid
flowchart LR
  INPUT[Same reviewed source and Solo] --> PLAN[Same section and harmony plan]
  PLAN -.-> TASK[Candidate: cross-phrase background tasks]
  TASK -.-> MOTIF[Input-derived motif memory and independent rhythm clock]
  MOTIF -.-> ENTRY[Entrances, responses, long-gap exits]
  ENTRY -.-> REALIZE[Existing pitch and syllable realizer]
  REALIZE -.-> REVIEW[Score inspection and loudness-matched comparison]
  REVIEW -.-> HUMAN[Bobby listening acceptance]
```

- `planBackgroundContinuity` builds a complete-song timeline before section
  rendering. Short Solo breaths do not restart motifs; long silence or a changed
  motion policy begins another episode. Identical rhythm motifs can recur.
- Motifs come from the input melody, never a reference-score template or song
  name. Upper-voice tasks use register clearance; support can enter after the
  first phrase, and responses occupy actual Solo gaps. Bass retains its own
  harmonic landmarks. This is a deterministic candidate, not a trained model.
- Generated backgrounds use a half-beat clock. A sixteenth Solo pickup must not
  permanently offset a repeated background and cause short chord-edge pieces.
  Solo itself is not quantized or edited by this layer.
- Frozen comparison: old v2, previous phrase candidate, new continuity candidate;
  same input, Solo, Solo+SATB, harmony, plan, pitch allocator, syllable mapping,
  tempo, sample renderer and part mix. Private files stay outside Git.
- Limits: the existing section plan still uses heuristic eight-bar blocks;
  chord-boundary articulation, independent pitch-line development and phonetic
  rendering are not redesigned here. Static constraints are not musical approval.
  All nine newly studied references are development material, not blind holdouts.

## 2026-11-15: OMR text layer v9 — performance marks (D4), confirmation test C4 passes; on by default

Text layer only; notes still never edited. v9 (`657c723`) was developed on a new dev set D4 and frozen by file hash; C4 is fresh public data with the C3 gates unchanged, written before any D4 or C4 item was opened, run once. C3 was not used for tuning.

- **D4 (development only).** 24 new SLUB scans (6 instrumental / 18 vocal, labelled from thumbnails before recognition) and the 16 OLiMPiC scanned piano systems whose reference prints words (rit., poco riten., mit Ped., M.D.). Change kept: performance marks, dynamics and their abbreviations and OCR spellings below a staff ("Poc", "PocP", "dol.", "f'z", "Volti.", "M.D.", "Ped.", "rallent.") are not lyrics, word by word after dropping dots and apostrophes; a row of mostly such marks is dropped. Words that are also sung ("ten", "tempo", "dolce", "poco", "sempre") stay lyrics when alone. D4 instrumental pages 4 → 0 false syllables; vocal pages lost 3 syllables, all marks on inspection ("dol.", "fz", "SPb2"). All earlier dev sets and Kong Er unchanged.
- **C4 result.**

  | Gate | Result | |
  |---|---|---|
  | Notes unchanged | 168 / 168 pages | pass |
  | 40 new lead sheets, clean: lyrics, chords ≥ .85 and ≥ Audiveris | .859, .853 (Audiveris .626, .597) | pass |
  | Same, simulated photo: ≥ .70 and ≥ Audiveris | .788, .828 (Audiveris .287, .210) | pass |
  | 25 further OpenScore Lieder (train split) re-rendered: verse-1 sequence F ≥ .75 and ≥ Audiveris | .857 (Audiveris .644) | pass |
  | 24 new SLUB scans: failure ≤ 15 %; instrumental pages (≥ 4) ≥ 80 % with no false lyric, ≤ 2 per page | 1 / 24 failed (a c. 1600 blackletter part book, homr gives no output); 10 / 11 instrumental pages clean, 0.09 per page | pass |
  | Vocal scan pages with no lyrics ≤ 20 % | 1 / 13 (the same failed page) | pass |
  | Kong Er: 268 syllables in verse 1, OCR agrees ≥ .95, part names on all pages | 268, .992, all 人声 / 钢琴 / 弦乐合奏 | pass |
  | Report only: 40 OLiMPiC scanned piano systems, false lyrics | 0 | — |

  The one false lyric was "scherz" (cut-off scherzando) under a clarinet piece.
- **Decision.** Every gate passed, so the text layer now runs by default with homr (upload default, API client, import dialog box ticked; it can be turned off). Real phone photos remain unmeasured until Bobby takes them; scanned and photographed lyrics still need proof-reading against the source image.

## 2026-11-15: OMR text layer v8 — chord fix on D3, third confirmation test C3 (still off by default)

Text layer only; notes still never edited. v8 (`5152bdf`) was developed on a new dev set D3 and frozen by file hash; C3 is fresh public data with the C2 gates unchanged, written before any C3 item was opened, run once. C2 was not used for tuning.

- **D3 (development only).** 40 further OpenEWLD lead sheets (crc32 positions 91–130), clean and simulated photo. Changes kept: wider chord spellings (Maj7, MA7, -7, 7+, 7#5, 7(b9), 7sus, m9, °7 …, mapped to MusicXML kinds); chords printed glued together ("D7/F#A7/E") are split and placed by character position; the whole gap between two systems is also the lower system's chord zone; the OCR extractor no longer crashes on RapidOCR's empty placeholder lines. D3 chords .858 → .876 clean, .855 → .876 photo; lyrics unchanged. Not tuned: Verovio draws ♭/♯ inside chord names in its music font, which OCR misses; printed lead sheets mostly use text b/#.
- **C3 result.**

  | Gate | Result | |
  |---|---|---|
  | Notes unchanged | 117 / 117 pages | pass |
  | 40 new lead sheets, clean: lyrics, chords ≥ .85 and ≥ Audiveris | .894, .860 (Audiveris .791, .680) | pass |
  | Same, simulated photo: ≥ .70 and ≥ Audiveris | .771, .825 (Audiveris .433, .324) | pass |
  | 25 OpenScore Lieder (train split) re-rendered: verse-1 sequence F ≥ .75 and ≥ Audiveris | .922 (Audiveris .696) | pass |
  | 12 new SLUB scans: failure ≤ 15 %; instrumental pages ≥ 80 % with no false lyric, ≤ 2 per page | 0 / 12 failed; 4 / 6 instrumental pages clean (.667), 0.5 per page | **fail** |
  | Vocal scan pages with no lyrics ≤ 20 % | 0 / 6 | pass |
  | Kong Er: 268 syllables in verse 1, OCR agrees ≥ .95, part names on all pages | 268, .992, all 人声 / 钢琴 / 弦乐合奏 | pass |

  The three false lyrics were performance marks printed under keyboard staves of two sonata scans: "Poc" and "P" (poco, p) and "dol" (dolce). Two oversize scans were shrunk to Coro's 3500-pixel upload limit before recognition, the same rule the upload path applies; this is recorded in the protocol.
- **Decision.** One gate failed, so the layer stays an off-by-default experiment, with chord symbols now passing on fresh data. C3 is not used for tuning. Real phone photos remain unmeasured until Bobby takes them.
## 2026-11-15: OMR review data for the side-by-side editor (review layer)

Implements the interface decision of 2026-11-15. The score itself is unchanged; this layer only describes where it sits on the pages.

- **What the server writes.** Each recognized `<note>` gets `id="omr-{page}-{k}"` (on a copy; homr's raw page MusicXML stays as written). `OmrJob.review` carries page sizes, staff boxes, measure boxes, approximate note anchors and review issues; it is also saved as `review.json` in the job folder.
- **Measure boxes.** Boundaries start halfway between neighbouring measures' note anchors and snap to an ink column that crosses the staff lines of most staves of the system (a barline, not a stem). Edges that found one are `barline`; the first and last edge of every system stay `estimated`.
- **System ends (2026-11-15, later).** The last edge of a system now snaps to the barline that closes it (rightmost ink column right of the last note, within three staff spaces of the staff's or the system's typical box end, so a final double bar closes on its thick stroke); the first edge snaps to the system barline when one is printed (multi-staff systems), else stays `estimated`. Full upload path: public two pages 42 → 47 of 52 edges on barlines (the 5 left are single-staff system starts, which print no barline); Kong Er pages 1–6 66 → 138 of 144. Visual check on these and on 9 SLUB scans (overlays kept locally): closing edges sit on the printed line; scan edges on barlines 308 → 391 of 503 per side across all 17 pages. Still estimated: interior edges next to whole-bar rests, faint or broken scanned barlines (a choral page keeps 25 of 55), and one skewed Bach fugue scan where no column crosses the staves at all.
- **Issues (no confidence scores).** `measure-overfull` / `measure-underfull` (beats read vs. meter, with a note that pick-ups and repeat halves are legitimate), `no-anchor`, `page-part-mismatch`, and, when the text layer runs, `text-discarded` (check) and `text-attached` (info) from its evidence.
- **Measured.** Two public pages (tests/fixtures/omr-review): 112/112 notes anchored, 42 of 52 edges on barlines, the 10 estimated ones are system ends, four real underfull bars (pick-up, repeat halves, last bar). Kong Er pages 1–6 (private, local check only): 604/604 notes anchored; 66 of 72 inner edges on barlines, all 72 system-end edges estimated; one underfull bar.
- Anchors are attention centres, often half to two staff spaces off the note head; the editor must say so.


## 2026-11-15: OMR text layer v7 — second confirmation test C2 (still off by default)

Text layer only; notes still never edited. v7 (PR #28, `03cd055`) was developed on a new dev set D2 and frozen; C2 is fresh public data, rules written before any of it was opened, run once.

- **D2 (development only).** OpenScore Lieder dev pages, 25 new SLUB Dresden scans (11 instrumental / 14 vocal, labelled from thumbnails before recognition), 4 quartet pages, plus the earlier lead-sheet set for regression. Changes kept: no lyrics under a keyboard grand staff; a lyric row must follow its staff's note onsets (a few words over many onsets is a caption; rows of mostly numbers are footnotes; a lone letter is a misread mark unless it is a common one-letter word); words run together in the image are cut at note positions, only before a capital or after punctuation. Rejected: re-splitting OCR words at ink gaps (lead sheets .892 → .800). Found: the LilyPond page images in `zzsi/openscore` print words of a lyric line without spaces, a rendering defect, so C1's art-song item mostly measured that; C2 re-renders the same reference MusicXML with Verovio and keeps the LilyPond images as an ungated stress test.
- **C2 result.**

  | Gate | Result | |
  |---|---|---|
  | Notes unchanged | 129 / 129 pages | pass |
  | 30 new lead sheets, clean: lyrics, chords ≥ .85 and ≥ Audiveris | .881, **.837** (Audiveris .683, .610) | **fail** |
  | Same, simulated photo: ≥ .70 and ≥ Audiveris | .773, .823 (Audiveris .336, .270) | pass |
  | 25 OpenScore Lieder (test split) re-rendered: verse-1 sequence F ≥ .75 and ≥ Audiveris | .821 (Audiveris .547) | pass |
  | 12 new SLUB scans + 8 orchestra pages: failure ≤ 15 %; instrumental pages ≥ 80 % with no false lyric, ≤ 2 per page | 1 / 20 failed; only 50 % clean, 8.75 per page | **fail** |
  | Vocal scan pages with no lyrics ≤ 20 % | 0 / 11 | pass |
  | Kong Er: 268 syllables in verse 1, OCR agrees ≥ .95, part names on all pages | 268, .992, all 人声 / 钢琴 / 弦乐合奏 | pass |
  | Stress test, LilyPond art-song images (no gate) | .379 | — |

  False lyrics on instrumental pages came from a piano method's prose paragraph (52 syllables), a chorale book's hymn titles (14) and the orchestral "a 2" mark (4). Four orchestra pages (Bach B-minor Mass) print choral lyrics; they were relabelled vocal after recognition had run, and this is recorded.
- **Decision.** Two gates failed, so the layer stays an off-by-default experiment. C2 is not used for tuning. Next: chords on a new dev set D3 and a fresh confirmation C3. New real phone photos remain unmeasured until Bobby takes them.

## 2026-11-14 evening: OMR text layer — lyrics, chord symbols, part names (text layer, experimental, off by default)

One layer added on top of homr; homr's notes are never edited (checked per page, before/after identical on every test page, otherwise that page's text is dropped).

- **What it does.** Per page: homr's staff boxes (`--write-staff-positions`, mapped back through homr's own autocrop) and note positions (`imgpos`) define zones. Text boxes come from the PDF's own text layer when the page has one, otherwise from RapidOCR (PP-OCRv6, bundled with homr, offline). Below a staff → lyric syllables aligned to sung notes by x; above → chord symbols (strict regex) or section words; left margin → part name. Raw per-page homr MusicXML, the text-layer page and `text-evidence.json` (every box: attached where, or why discarded) are all kept.
- **Evaluation (rules written first; private `work/omr-20261114/PROTOCOL-text.md`).** Public pages only: 30 public-domain OpenEWLD lead sheets rendered by Verovio (10 held out) and the 8 Sheetly benchmark pieces with lyrics, clean and simulated photo; reference = the source MusicXML. Strict match: same bar, onset within 1/16 beat, verse number, text.
  - Pre-registered version (v4) on the held-out set: lyrics F clean .916 / photo .773, chords .904 / .606; Audiveris `read_text` .811 / .538 and .628 / .340. It failed the Kong Er check: 36 of 268 syllables were put in verse 2 because the engraver lowered single syllables under low notes.
  - **Shipped version (v6) is a post-hoc fix**, so its held-out numbers are reference only: lyrics clean .916 / photo .789, chords .904 / .883; Sheetly 8 lyrics .738 / .621. Changes: verse numbers by x-overlap packing; staff boxes mapped back through homr's autocrop; staff groups chosen by homr's note positions (a piano-only intro system no longer breaks the page); performance terms (pizz., a tempo …) are not lyrics.
  - Kong Er (private, reference = the PDF's own text): 268 syllables, all verse 1; OCR route agrees syllable by syllable .985 clean / .945 simulated photo; part names 人声 / 钢琴 / 弦乐合奏 on all 19 pages.
  - Real phone photos (sheet-music-photos, CC0, one vocal page × 8 photos, relative to the same page's scan): verse-1 text sequence agreement .42–.98, two tilted/background photos below .5. On instrumental pages a few stray words (footer, "NOTE") are still read as lyrics.
- **Confirmation test C1 (frozen code, new data, one run; rules written before the data was opened).**

  | Gate | Result | |
  |---|---|---|
  | Notes unchanged on every page | 189 / 189 | pass |
  | 30 new lead sheets, clean: lyrics, chords ≥ .85 and ≥ Audiveris | .878, .860 (Audiveris .729, .615) | pass |
  | Same, simulated photo: ≥ .70 and ≥ Audiveris | .857, .855 (Audiveris .333, .285) | pass |
  | 20 OpenScore Lieder pages (LilyPond engraving): lyric sequence F ≥ .75 | .353 (Audiveris .316) | **fail** |
  | 109 real 1805–1929 scans: failure rate ≤ 15 %; instrumental pages ≥ 70 % with no false lyric, ≤ 3 per page | 0 failures; only 14 % clean, 9.8 false syllables per page (pedal marks, copyright lines, instrument names, ornaments read as CJK) | **fail** |
  | Kong Er: 268 syllables in verse 1, OCR agrees ≥ .95, part names on all 19 pages | 268, .985, all 人声 / 钢琴 / 弦乐合奏 | pass |

  New real phone photos were not available (the public set's 24 photos had been used), so real-photo accuracy is still unmeasured.
- **Shipped as an experiment, off by default.** `text_layer=false` unless the import dialog's experimental box is ticked. When on, imported projects keep lyrics (verse 1), chord symbols and part names (also written as `part-abbreviation`, so later systems keep the name) through Coro's normal MusicXML import.
- **Kong Er checks.** The PDF prints no chord symbols and no tempo (65 BPM exists only in the MIDI), so the missing chords and the default 100 BPM are not recognition losses; the later-system "P1" label was an import fallback and is fixed by the abbreviation.
- **Not done.** A fresh untouched test set for a clean confirmation; Chinese jianpu; rehearsal marks/repeat words are written as `<words>` only and are not used downstream.

## 2026-11-14: score input — homr becomes the default OMR engine (recognition layer)

One layer changed: which recognizer reads PDF/images. Raw output of every engine is kept; Audiveris stays installed and selectable.

- **Pre-registered A/B.** Rules were written before any run (private `work/omr-20261114/PROTOCOL.md`).
  - Public pages: the 31 Sheetly OMR benchmark pages (CC BY 4.0) in four conditions: clean render (~242 dpi), half-resolution (~121 dpi), simulated scan (tilt ±1.5°, blur, noise, JPEG), and the benchmark's own simulated phone photo.
  - Metric: the benchmark's strict F1 (pitch, onset in bar and duration all right, page 1). Our run of its scorer on its published Audiveris files reproduces 88.43 / 50.43.
  - Fixed 11-piece TEST split (`crc32(slug) % 3 == 0`), run once; any rule tuning only on the other 20.
- **Result, strict F1 on TEST (all 31 in brackets).**

  | Condition | Audiveris 5.11 (current) | homr 72fdfa8 | copisteria 1.3.4 |
  |---|---:|---:|---:|
  | clean | 79.3 (87.6) | **97.3 (96.7)** | 96.1 (96.0) |
  | half resolution | 74.9 (82.3) | **97.7 (96.9)** | 96.1 (96.1) |
  | simulated scan | 73.4 (83.8) | **97.4 (97.3)** | 95.9 (95.7) |
  | simulated photo | 26.9 (32.5) | **97.2 (96.7)** | 73.7 (71.4) |
  | pieces with no output (all 31) | 1 / 1 / 1 / 16 | 0 | 0 |

- **Same Kong Er ruler as 2026-11-13** (bars 1–70, same pitch on the same sixteenth; all parts, lead in brackets):
  - Audiveris: PDF .880 (.967), half-res .798, scan .723, photo 0 (rejected as "several movements").
  - homr: PDF through Coro's real `recognize()` .901 (.995); half-res .897, scan .901, photo .897 (.955).
  - These are still synthetic degradations of a vector export. Real phone photos, real scans, handwriting and jianpu are not measured.
- **Shipped.** `engine` = `auto` (default: homr, falls back to Audiveris only when homr returns nothing) / `homr` / `audiveris`.
  - homr runs as a separate AGPL process from `models/omr/homr` (`scripts/setup-omr-homr.sh`), pinned commit, SHA256-checked weights, private HOME and blocked proxies.
  - Per-page raw MusicXML is kept in the job folder; pages are merged with homr's own page joiner. Different part counts across pages are reported, not hidden.
  - Old requests without `engine` keep using Audiveris.
- **Rejected / not shipped.**
  - copisteria: weaker on photos and on Kong Er scan/photo; kept as a candidate.
  - Measure-level fusion (take the other engine's bar when homr's bar does not fill its meter): +0.7 clean, −0.6 scan, −2.5 photo on DEV, so it never reached TEST.
  - Cross-engine disagreement as a confidence score: on TEST, bars where homr and Audiveris agree were still wrong 2–10% of the time, so it is not a confidence. Not shown as one.
- **Known gaps of homr.** No lyrics, chord symbols or part names (0 in every output); about 0.7 of the reference's ties; parts named Voice/Piano. Audiveris remains the choice when you want it to try lyrics.
- Test pass and these scores are not musical acceptance. Compare against the source page before rehearsal.

## 2026-11-15: score input and editor status

```mermaid
flowchart LR
  PDF[PDF / image] --> HOMR[homr notes, Audiveris fallback]
  HOMR --> TXT[Text layer v8, off by default]
  HOMR --> REV[Review data: page boxes, bar boxes, note anchors, issues]
  REV --> UI[Source-image review panel and unified review queue]
  TXT --> UI
  UI --> ED[Keyboard and mouse editor: pitch, duration, tuplets, voices, ranges, bars]
  ED --> SCORE[Reviewed editable score]
```

- **Production:** homr OMR; experimental text layer v8 (off by default); per-note
  `sourceRef` and `source.omrReview`; source-image review panel with two-way
  jumps; one review queue filtered by reason.
- **Editor layers merged:** keyboard proof-reading (#27), source review (#31),
  range select/copy/paste and voices 1-4 (#33), tuplets and onset repair (#34),
  mouse note entry (#36), insert/delete bars (#37).
- **Verified:** a formal homr upload of Kong Er pages 1-6 mapped 604/604 notes to
  the page; clicking a score note opened the matching page region, and `]`
  moved to the next review item.
- **Open:** bar edges at the start and end of each line are estimated. The text
  layer failed its confirmation tests on instrumental scan pages (performance
  terms read as lyrics). Real phone photos remain untested.

## 2026-11-14: work-computer priority moves to score input and editing

Bobby's listening review: none of the first Solo + SATB drafts is yet a
qualified a cappella arrangement. Arrangement work moves to his personal
computer, where more reference arrangements are available. This computer now
focuses on reliable score input and an efficient correction/editor workflow.

```mermaid
flowchart LR
  PDF[PDF / image / MusicXML / MIDI] --> OMR[homr default OMR, Audiveris fallback]
  OMR --> TEXT[Text and structure layer: lyrics, chords, part names, repeats]
  TEXT --> MAP[Page coordinates and suspicious-bar evidence]
  MAP --> EDIT[Crescendo-informed correction and notation editor]
  EDIT --> SCORE[Reviewed, editable score]
  SCORE -. personal computer .-> ARR[A cappella arrangement]
```

- **Production now:** homr is the default PDF/image engine; Audiveris remains an
  explicit choice and automatic fallback.
- **OMR session:** next layers are text/structure, real-photo and real-scan
  evaluation, then page-region mapping for correction.
- **Editor session:** study Crescendo's interaction model with REA and direct
  use, then independently implement high-value input, selection and correction
  workflows in Coro. Do not copy proprietary code or assets.
- **Arranger:** `solo-satb` remains available for comparison, but it is not
  accepted as a qualified arrangement and is not active work on this computer.

## 2026-11-14: arranger v2 first listening draft

Layers changed one at a time: input normalization, then arrangement.

```mermaid
flowchart TD
  IN[MusicXML / MIDI / OMR score] --> NORM[Input normalization: MIDI notation gate restore]
  NORM --> SRC[Source score: lead, chords, optional bass]
  SRC --> PLAN[Section plan: rule or model]
  PLAN --> SOLO[Solo locked: pitch, onset, duration, lyric unchanged]
  PLAN --> SATB[S/A/T skeleton by chord slot]
  PLAN --> BASS[Bass role: sustain, pulse or groove]
  SOLO --> CHECK[Score validation, rendered score and synthetic playback]
  SATB --> CHECK
  BASS --> CHECK
  CHECK --> REVIEW[Human score reading and listening]
```

- **MIDI input.** `fromMidi` now restores written durations only when one export
  gate dominates the file. A free-length control is unchanged. On two local
  Crescendo exports, MusicXML 64th-note elements fall 3392 -> 212 and
  6140 -> 89. Remaining odd values include long pedal/rubato events and are not
  forced onto a grid. `fromMidi(bytes, { restoreNotation: false })` keeps raw values.
- **Solo + SATB.** A new `solo-satb` preset keeps the selected lead as its own
  Solo line. It does not choose an octave, fold notes or shorten tails. Existing
  SATB/SSAA/TTBB presets remain on the v1 engine.
- **Planning.** The same deterministic realizer accepts a rule plan or a model
  plan. On Kong Er, a separate Opus 5.5 High planning session read only bar-level
  structure, not lyrics or the private arrangement.
- **Status.** Tests and engraving passed. A first rendered review found wordless
  lead-following written as repeated "Ooh" on every short attack; it now follows
  phrase anchors. Listening acceptance is still pending.

## 2026-11-13: product pivot — score → a cappella arrangement becomes the core

Decision (Bobby, 2026-11-13): the core path is now a reliable score turned into a
singable a cappella arrangement. Audio-to-full-score becomes a draft input. Full
evidence and the new pipeline diagram are in [PRODUCT_DIRECTION.md](PRODUCT_DIRECTION.md).

- **Evidence.** No published system reaches ~85% for full multi-instrument songs.
  - Vendor self-benchmarks give score-level means of .61–.67: rock band .36, orchestra .22.
  - Independent and academic pop results are lower (MulTTiPop onset F1 about 38).
- **Same song, same reference.** Kong Er bars 1–70, exact pitch on the same sixteenth:

  | Route | Lead | Piano | Strings | All |
  |---|---:|---:|---:|---:|
  | Audio, formal job `73ec215e…` | .749 | .611 | .198 | .548 |
  | Local Audiveris reading the printed PDF of the same hand score | .967 | .870 | .807 | .880 |

  The PDF is a clean vector export, the best case for OMR. Scans, photos and jianpu were not tested.
- **The arranger, not the input, is the bottleneck.** Given the 100%-correct hand
  score, the current `arrangeForVoices` output is mechanical:
  - It moves the lead an octave up into Soprano.
  - A/T/B repeat one rhythm in all 70 bars, with only oo/dm.
  - VP is a fixed pattern throughout.
  - Its own report flags only octave folds, inferred chords and three large leaps; nothing flags the uniform texture.
- **Input bug found.** Some notation-software MIDI exports gate notes at about 95%
  (0.475 beat for 0.5). `fromMidi` keeps that, so MusicXML export shows 64th-note
  fragments and quintuplets. MusicXML input does not have the problem.
- **Maintenance mode.** Note-level piano inner voices, strings and drums from audio
  get bug fixes only. Lead and harmony recognition stays with the vocal & harmony
  session, because it feeds the arranger.
- **Arranger v2 research.** Running in a With (Claude Fable 5.2 High) session.
  - Brief and plan are private: `work/research-20261114-arranger/`.
  - No arranger code changes until Bobby approves the plan.

## 2026-11-12: official LRC baseline; backing second layer and multi-singer separation rejected

- **LRC input (production, no code change).** The 《空耳》 lyric input is the
  official NetEase line-timed LRC. The text matches two other sources. Line times
  move to a clean lead-stem onset only within 0.7 s.
  Formal upload `73ec215e…` on main `23a5bcd` reproduces the offline baseline
  note for note. Lead 1-70 exact 239 -> 245, re-attacks 67 -> 76, S2 8 -> 7,
  extra 46 -> 39, but bars 55-70 41 -> 39. Every other part is identical.
  This upload is now the baseline for A/B.
- **Rejected (vocal session, one run each).**
  - `syllable-scoop-grace-1`: 245 -> 249, but bars 13-24 -2 and re-attacks -2.
  - `word-onset-written-1`: S2 7 -> 6, below the <= 4 gate.
- **Backing second layer `cuesta-second-voice-1`** (recognition layer, candidate, not merged):
  - **What it does.** Cuesta Late/Deep multi-F0 (MIT) runs on the same KARA2 backing stem. It adds a voice 2 to the single 「和声」 staff. It excludes the lead pitch, the existing line, and that line's octave.
  - **Gates.** All seven pre-registered gates passed on one run:
    - 46/51 added notes are supported by pYIN or Basic Pitch.
    - 2/51 are unison with the lead.
    - Control sections get 0 added notes.
    - The 78 existing notes and every other part are identical.
  - **Coverage.** The line now covers more of the backing time that is voiced at a pitch distinct from the lead, in bars 47-64: 46 % -> 54 %.
  - **Judgement.** The added layer is pointillistic: 45/51 are sixteenths. Bars 56-59 gain 7 notes.
  - **Bobby's listening (11-12): rejected, too fragmented.** The formal lead + one-line harmony sounds better. Production keeps the 78-note line unchanged.
- **SepACap multi-singer separation, bars 56-59** (recognition layer, vocal & harmony session): **abandoned on pre-registered gates**, one run, no retuning.
  - **Input.** The KARA2 backing stem. Controls: bars 13-16 (no backing) and 47-50 (single harmony).
  - **Low layer separates.** The bass and tenor outputs follow the formal octave-below line on about 70 % of voiced frames.
  - **Upper (female) layer does not.** The selected upper output fails three gates:
    - 23 % of its frames are unison with the lead (gate <= 20 %).
    - It is only 12 dB quieter in the no-backing control (gate >= 20 dB).
    - Only 21 % of it lands on the single harmony line in bars 47-50 (gate >= 50 %).
  - **Through GAME.** 13 notes; 9 are a sixteenth or shorter; mean 0.31 beat. Only 3/13 are supported; 4/13 are unison with the lead. This is no more continuous than Cuesta.
  - **Likely cause (not verified).** A domain gap: clean jaCappella multitracks versus a -30 dB KARA2 residual with lead bleed. UNMIXX was not run.
  - **Production.** It keeps the one-line, 78-note harmony, which Bobby preferred by ear.

```mermaid
flowchart LR
  K[KARA2 backing stem · recognition] --> BG[GAME Medium + FCPE · recognition]
  BG --> V1[Harmony voice 1 · 78 notes · production]
  K -.-> CU[Cuesta Late/Deep multi-F0 · recognition · candidate]
  LP[Lead pYIN + existing line +-12] -.exclude.-> CU
  CU -.-> V2[Harmony voice 2 · 51 notes · rejected by ear: too fragmented]
  V1 --> H[One 「和声」 staff · production]
  K -.-> SEPA[SepACap multi-singer separation, bars 56-59 · rejected on gates: upper output is lead bleed]
```

## 2026-11-11 evening: listening feedback round 2

Bobby listened in Chrome (Safari's media process was wedged, see below).
Section quality against the hand score, formal job `24b80117…`, evaluation only:

| Part | 5–20 | 21–35 | 36–43 (interlude) | 44–54 | 55–66 |
|---|---:|---:|---:|---:|---:|
| Lead F | .71 | .78 | – | .71 | .77 |
| Piano F | .72 | .61 | .69 | .53 | .53 |
| Strings F | – | .21 | .24 | .27 | .13 |

After the interlude the piano loses accuracy (missed, extra and octave notes all rise), and the strings
part writes 2.5–4× the hand score's notes. The hand score's strings after the interlude are
incomplete, so bars 44–66 are only indicative for strings.

Work routed to the existing dedicated sessions (Bobby's preference: no new session per issue):

```mermaid
flowchart LR
  FB[Listening feedback 11-11] --> V[Vocal & harmony session]
  FB --> S[Strings session]
  FB --> P[Piano session]
  FB --> M[Main session]
  V --> V1[One harmony line after the interlude; pitch/duration feel unnatural]
  V --> V2[Consonance prior: choose between acoustic candidates only]
  S --> S1[Ensemble too dense: cap voices or split into violin/viola/cello]
  P --> P1[Arpeggio mark misplaced on a split-staff chord]
  P --> P2[Unrecognised spread chord, first note cut to a 16th]
  M --> M1[Audio hygiene so Coro cannot wedge Safari audio]
```

Outcome of the three dedicated sessions. Each rule was written before its numbers were seen and run once on Kong Er:

| Session | Change | Layer | Result | Decision |
|---|---|---|---|---|
| Piano | Arpeggio line drawn on its own chord in beamed, up-stem groups (`alignEngravingArpeggios`, app/PDF/video) | layout | detached lines 2 → 0; arpeggio count 51 → 51; notes unchanged | merged (PR #15) |
| Piano | Regroup the bar-10 spread chord | notation inference | still fails "80% long" (A4/C#4 releases recognised short); removed correct rolls at bars 65–66 | rejected |
| Piano | Lengthen A4/C#4 releases from both ByteDance views | recognition | premise not met: no A4 attack in the stem view; views disagree on C#4 | not implemented |
| Vocal & harmony | Consonance tie-break between acoustic pitch candidates | recognition (pitch choice) | agreement with an independent pYIN contour 52 → 47 of 76 | rejected |
| Vocal & harmony | Use FCPE pitch when it is stable and disagrees with GAME | recognition (pitch choice) | 6 notes changed, 3 match pYIN (gate 60%) | rejected |
| Strings | Source-evidence gate for string notes | recognition | bars 21–43 exact 37 → 24 | rejected |
| Strings | Three single lines (violin/viola/cello) by register | notation inference | lower F in 21–43; lost real violin notes in a synthetic check | rejected |

What was learned:

- **Piano after the interlude:** wrong-pitch and octave errors grow once the strings enter. Octave errors go from 18 to 38–40 per section. They are not leaks from the vocal or string reference lines; YourMT3+ recognition is limited in a denser mix.
- **Harmony:** the formal score has one line. Only about two thirds of its notes agree with the pitch the backing stem sings. About half of the second voice after bar 47 is not transcribed, and bars 56–59 come out as parallel octaves. A consonance prior made the line look more consonant on paper but moved it away from the sung pitch, so it is not a pitch estimator.
- **Strings:** in Kong Er the strings often double the piano or the voice in unison. Stem-energy rules therefore cannot tell a leak from a real doubling: 11 of the 37 matched notes are piano- or vocal-dominant in the stems.
- **Next step:** all three remaining problems need better recognition, for example a multi-voice singing model on the backing stem, or syllable evidence from a corrected LRC. More rules in the notation layers will not fix them.

Consonance prior (Bobby's idea): 50 of 78 backing-line notes are outside the piano's sounding
pitch classes; 44 of 78 are non-chord tones of Coro's own chord symbols, against 143/340 for the lead.
The prior may only decide between candidates that already have acoustic support (GAME pitch vs
FCPE contour, octave or neighbouring semitone). It never invents or deletes notes, and must not
use chord symbols inferred from the same uncertain notes. It was tested once and rejected (see the table above).

Safari: after an AirPods route change, `com.apple.WebKit.GPU` (running for 26 days) failed to
acquire the CoreAudio assertion (RBS error 4099) and `_StartIO` failed until Safari was quit.
Coro now keeps one media element per context, warms samples in an OfflineAudioContext, and
suspends the audio device after 20 s idle or when hidden (PR #14).

## 2026-11-11 vocal attempts rejected (no code shipped)

Both were written down before their numbers were seen and run once on Kong Er.

| Attempt | Layer | Kong Er result | Decision |
|---|---|---|---|
| `scoop-grace-1`: an unworded short lower note glued to a stable target 1–3 st higher becomes a grace note before the target | notation inference | exact 239 → 243; reattacks 67 → 64; bars 13–24 and 45–54 each −1 | rejected |
| Phase tolerance band: accept the whole span from the raw onset back to the raw onset minus 0.06 s, instead of shifting by 0.06 s | notation inference | exact 239 → 236; S2 still 8 | rejected |

Without lyrics, a sung scoop and two syllables on adjacent pitches look the same,
and the onsets helped or hurt by the song-level vocal phase overlap. Both need
syllable evidence (LRC + SOFA). Diffs are kept privately in `work/vocal-scoop-20261111/`
and `work/vocal-phase-20261111/`.

## 2026-11-11: drum-kit evidence gate (`drum-kit-evidence-1`, recognition layer)

Kong Er has no percussion, yet YourMT3+ emitted 25 GM drum events (program 128)
that reached the score as a 打击乐候选 part. Diagnosis on the formal upload, with
measurements only and no listening by the assistant:

- Seven instants (bars ~26, 29.75, 41, 54.9, 61, 63) carry a real burst in the
  Demucs drum stem: a ~43-58 Hz decaying sine, sliding downward, about 6 dB above
  the song's mixture RMS, with no energy above 2 kHz and the bass/piano low notes
  sounding together. These are low impacts (sub-bass thumps on bar downbeats),
  heard by YourMT3+ as kick plus toms. They have no snare, hi-hat or cymbal transient.
- The other ten instants have no drum-stem energy (-44 to -60 dB). They fall on
  piano chord attacks, short string articulations and vocal sibilance/breaths. The
  closed hi-hats at bars 60.6-60.9 and 62.75 match >5 kHz rises only in the vocal stem.

YourMT3+ and Demucs agree on the low thumps, so a per-event energy check
would keep exactly the wrong events. The gate instead judges the whole song: a
drum kit produces steep 3-12 kHz onsets that the drum source owns. Rule
registered before any measurement: count drum-stem onsets rising ≥12 dB within
100 ms and no more than 10 dB below the mixture in that band. With ≥32 onsets every native
drum event is kept; otherwise all are withheld from the default score. They
remain in `candidateEvents` and in `sourceRefinement.drumKit.withheldEvents`.
`multi-events.json` is never rewritten. Without a drum stem the gate keeps the events.

```mermaid
flowchart LR
  subgraph before[Before]
    A1[YourMT3+ multi-events.json<br/>isDrum events] --> B1[build_source_proposal<br/>fuse / piano / strings / vocal]
    B1 --> C1[parts_from_multi_events] --> D1[打击乐候选 part]
  end
  subgraph after[After]
    A2[YourMT3+ multi-events.json<br/>unchanged] --> B2[build_source_proposal]
    S[Demucs stem-drums.wav<br/>+ analysis.wav] --> G{drum-kit-evidence-1<br/>3-12 kHz kit onsets ≥ 32?}
    B2 --> G
    G -- yes --> C2[parts_from_multi_events<br/>all drum events kept]
    G -- no --> W[withheldEvents audit<br/>+ candidateEvents]
    G -- no --> C3[parts_from_multi_events<br/>no percussion part]
  end
```

One run per song, no retuning. Kong Er: 0 kit onsets, 25/25 withheld, every
other part's note count is unchanged. Out of Time: 741 kit onsets, 786/786
drums kept. Hurt (NewJeans): YourMT3+ emitted no drum events, so the
gate had nothing to decide; it is not evidence about preserving real drums. The source
cache advances to `multiscore-sources-9`.

## 2026-11-10 afternoon: piano option B (finger gates + printed pedal)

Bobby chose option B: write what the fingers hold, and show the resonance as
a pedal mark. `multiscore-rhythm-7` changes two layers, one at a time, with
recognition fixed (pitches and attacks are identical to the accepted import).

- Notation inference: `_finger_gates_under_pedal`. When the same hand attacks
  again inside a note's written value while the measured pedal is down
  (pressed by `t + 0.12 s`, not lifted before `t`), the note is written to
  that attack and flagged `pedalSustain`. Kong Er: 337 notes.
- Presentation: `part.pedals` holds printed Ped./* marks. Detector fragments
  closer than 0.4 s merge; a pedal change prints only at a chord change
  within an eighth of a measured release; marks under a quarter beat are not
  printed (86 marks). `part.pedalSustain` holds the measured intervals
  (209) and drives playback resonance only. ABC prints Ped./* below the bass
  staff; MusicXML exports `<pedal>`. The cached-event score rebuild uses the
  same reprint rule as the formal upload.

| Kong Er, reference bars | accepted | option B |
|---|---:|---:|
| exact pitch+onset, 1–70 | 675/1072 | 675/1072 |
| duration agree, 1–70 | 388 | 475 |
| duration agree, 13–24 / 21–35 / 45–54 | 85 / 84 / 65 | 100 / 104 / 70 |
| dotted values | 142 | 137 |
| reference-free frame F (Kong Er / Fragile) | .618 / .615 | .668 / .615 |

A formal upload on the candidate instance reproduced the offline result note
for note, including all printed and measured pedal intervals. The mark
placement and the playback were checked in the rendered score; the musical
judgment of the pedal sound is Bobby's.

## 2026-11-10 research post and rejected vocal rule

The Xiaohongshu post lists RVC, so-vits-svc, UVR, audiocraft, demucs,
DiffSinger, stable-audio-tools, basic-pitch, jukebox and DDSP-SVC. Two were
tested against the accepted baseline:

- Vocal input Mel-Band RoFormer vs Demucs, both into GAME Medium with the
  same notation: 236 vs 239 exact (1–70). Bobby heard no difference between
  the two separations. Not adopted.
- Basic Pitch for piano: onset F .396 vs .584 for the current path. Not
  adopted.

Pre-registered vocal rule `approach-direction-and-energy` for bars 45–54
(allow falling scoops; an energy attack no longer blocks a merge) was run
once and abandoned: 45–54 exact 58 → 57, whole song 239 → 232, same-pitch
re-attacks 67 → 64. Audio rules alone cannot tell a word attack from a
scoop there; lyric/SOFA syllable evidence is needed.

## 2026-11-10 evening: backing-vocal line (`backing-dominant-line-1`)

Bobby heard at least one lead and two harmony voices in bars 55–66. GAME is a
monophonic model, so the full vocal stem gives one line. Each step below was
written down before its numbers were seen and run once.

| Step | Layer | Result | Decision |
|---|---|---|---|
| Lead from the KARA2 lead stem instead of the full stem | recognition input | 1–70 exact 239 → 238; 45–54 58 → 54 | rejected; lead stays on the full stem |
| Lead/backing separator: KARA2 vs becruily Mel karaoke (same Demucs stem) | recognition | Bobby's blind listen preferred KARA2 overall; becruily's backing carried more lead-pitch notes | KARA2 |
| Backing → YourMT3+ → joint two-voice assignment | recognition + notation | YourMT3+ decoded the backing as one voice (92 notes, no overlaps): A 83, B 0 | rejected |
| Backing → Basic Pitch → same assignment | recognition + notation | A 198, B 27; 40% of notes ≤ 1/32, rendered score unreadable | rejected |
| Backing → GAME Medium 8 steps → shared singing notation | recognition + notation | 78 notes, 3.8% ≤ 1/32 (lead 6.2%), no notes in the no-backing control bars, 0 lead duplicates in 55–66 | adopted |

What ships in the formal multi upload, after the GAME lead is final:

```mermaid
flowchart TD
  V[Demucs vocal stem] --> G[GAME Medium 8 steps · recognition]
  G --> SS[singing_score, lead · notation inference]
  V --> K[KARA2 lead/backing split · recognition]
  K --> BK[Backing stem]
  BK --> BG[GAME Medium 8 steps on backing · recognition]
  BK --> BF[FCPE on backing · recognition]
  BG --> BS[singing_score, no lyrics · notation inference]
  BF --> BS
  SS --> PRJ[Lead · Harmony backing line · instruments]
  BS --> PRJ
  BS -. failure .-> W[warning only; lead and instruments unchanged]
```

The part is named “和声 · 伴唱主导线” and plays the backing stem as its
reference audio. It is one line: when two backing voices sing at once it
follows the dominant one. The second harmony is not recovered and is not
invented. Recovering it needs a recognizer that is polyphonic for voices;
the two multi-pitch models tried here fail in recognition, not assignment.
The hand reference has no harmony voices, so the harmony is accepted by ear.

## 2026-11-10 piano regression repair

`multiscore-rhythm-6` fixes three notation-layer failures found by holding
decoded events fixed against the previous import. The two-voice keyboard cap
was shortening sustained inner notes in the canonical score, which also drives
playback. Keyboard voice allocation now preserves the inferred note gates and
uses another rhythm layer when necessary. A new bass pitch alone is not release
evidence; absent pedal detection does not rule out a finger hold.

Roll recognition checks plausible interleaving left/right hands, and a new
melody attack cannot truncate another chord tone's measured release. Automatic
beat-unit doubling requires a sustained sequence of short, independently
released attacks; dense held chords no longer count as a fast melodic line.
The original detected grid is retained for repeatable rebuilding.

The private comparison retains the actual 90-second import, a piano-only
ablation, and the combined grid/piano candidate. The full-song piano ablation
keeps every other part unchanged. Model events and user projects are preserved;
no reference notes feed inference. Some inner-note durations still disagree
with the human score, and additional written voices may be necessary. This is
a regression repair, not a claim that piano or vocal transcription is solved.
On 2026-11-10 Bobby accepted the retained comparison as the next development
baseline and requested publication. Remaining differences below stay open.

## 2026-11-10 accepted continuation baseline

`piano-two-view-consensus-2` recovers a held key's missing reattack only when
the stem and mixture piano views agree and native notes support a repeated
chord or regular running voice. These are two views of the same piano model,
not independent models. No previous attack is deleted; the old release is kept
as acoustic evidence. Existing finger-duration inference then sees the complete
run. The source-proposal cache advances to `multiscore-sources-8`.

`syllable-phrasing-5` makes partial-lyric exclusions local, keeps audio-only phase
inference in uncovered phrases, admits ordinary rhythm positions for regularly
repeated same-pitch syllables, and recognizes relatively dominant destinations
in short paired syllable scoops. Genuine word attacks and later melisma remain.
The timing audit now reports the canonical times actually played. No-lyrics
output is unchanged in the fixed-input song comparison.

The frozen GAME Medium / FCPE / piano evidence yields three recovered piano
attacks with none removed; the same-input vocal comparison improves early
repeated syllables. Reference notes are evaluation only. Voice bars 45–54 and
remaining piano inner/bass differences are still open. Keep the accepted
candidate and prior score separately. See `docs/WORK_COMPUTER_HANDOFF.md` for
the user's acceptance scope, private-asset requirements and new research link.

## 2026-11-11 string sections and instrument attribution (`instrument-sections-1`, `multiscore-rhythm-8`)

Feedback: the Kong Er strings were split too finely (violin, viola, cello and
ensemble all at once, each on 2–5 staves), and a harp appeared that is not in
the original backing.

Where the splitting came from:

| Layer | Before | After |
|---|---|---|
| Recognition (YourMT3+ mc13) | All string classes share decoder channel 5; one bowed texture is labelled 40/41/42/48 at the same instants. Harp (46) is 4 notes on the same channel | Unchanged; `multi-events.json` and `multi-source-events.json` are never rewritten |
| Source check | Exact same-time duplicate labels merged to 48 (30 events) | Unchanged |
| Attribution (new, readable score only) | One part per decoded program | One written form per song: either one string ensemble or at most violin/viola/cello. Sections only if solo classes are >= 50% of bowed notes and violin > viola > cello by median pitch. Classes with < max(12, 1%) notes fold into the same-decoder-channel part or a part covering >= 75% of them at unison/octave; otherwise unchanged. Every relabel is in `scoreConversion.instrumentSections` |
| Notation (`score_rhythm`) | Bowed parts used the generic run/held/low layers; `low` layer went to staff 2 | Bowed parts: one staff, voice 1 moving line with chords/double stops, voice 2 a long note across later attacks; same-attack same-pitch duplicates merged |
| Presentation (`engraving.ts`) | > 2 lanes per staff added auxiliary staves ("· 3", "· 4") | Unchanged code; a bowed part now arrives with one declared staff and <= 2 voices, so no auxiliary staff is created |

```mermaid
flowchart LR
  subgraph Before
    M1[YourMT3+ events · recognition] --> S1[Source check · recognition]
    S1 --> P1[One part per program: 40/41/42/46/48 · attribution]
    P1 --> R1[run/held/low layers, low → staff 2 · notation]
    R1 --> E1[>2 lanes → auxiliary staves · presentation]
  end
  subgraph After
    M2[YourMT3+ events · recognition] --> S2[Source check · recognition]
    S2 --> W2{Whole-song string writing · attribution}
    W2 -->|ensemble| EN[One 弦乐合奏 part]
    W2 -->|sections| SE[<= 3: violin / viola / cello]
    S2 --> F2[Low-evidence class: same channel or unison/octave cover → fold, else keep · attribution]
    EN --> B2[One staff, <= 2 voices, chords · notation]
    SE --> B2
    B2 --> E2[No auxiliary staff · presentation]
  end
```

Kong Er (cached events, development song, not blind; reference used only for acceptance):

| bars 1–70, strings | current | attribution only | attribution + notation |
|---|---:|---:|---:|
| string parts / staves | 5 parts / 13 staves (+ harp) | 1 / 3 | 1 / 1 |
| notes | 573 | 572 (1 harp unison absorbed) | 556 (16 same-attack duplicates) |
| exact / 212 ref | 77 | 76 | 76 |
| F | .196 | .194 | .198 |
| duration agree | 46 | 46 | 45 |

Regression on cached events (recognition unchanged): Fragile keeps all
high-evidence parts (2 clean-guitar notes fold into acoustic guitar, same
channel); a synthetic flute/violin/cello excerpt keeps violin and cello as two
parts and the flute unchanged; Sugar Plum Fairy (ensemble-dominated) becomes one
string ensemble and its bassoon/clarinet stay separate. Low-evidence guitar,
bass, synth lead and synth pad in Kong Er have no same-channel host and no
unison cover; they are kept unchanged and listed as pending in the audit.

## Production pipeline (main, 2026-11-12)

```mermaid
flowchart TD
  A[Upload] --> B[Decode + Beat This grid · input]
  B --> SEP[Demucs htdemucs_6s stems · recognition]
  B --> MT[YourMT3+ multi-instrument · recognition]

  subgraph Vocal["Lead vocal · syllable-phrasing-5"]
    SEP --> GE[GAME 1.0.3 Medium, 8 steps · recognition]
    SEP --> FC[FCPE f0 evidence · recognition]
    LRC[Optional LRC · official line-timed lyrics when available] --> SOFA[SOFA word boundaries · recognition]
    GE --> SS[singing_score: approaches, song-level vocal phase, rhythm · notation inference]
    FC --> SS
    SOFA --> SS
  end

  subgraph Backing["Backing line · backing-dominant-line-1"]
    SEP --> K[KARA2 lead/backing split · recognition]
    K --> BG[GAME Medium on backing + FCPE · recognition]
    BG --> BS[singing_score, no lyrics · notation inference]
    K -.-> CU[Cuesta multi-F0 voice 2 · rejected by ear]
    K -.-> SEPA[SepACap multi-singer separation · rejected on gates]
  end

  subgraph Sources["Source review · multiscore-sources-9"]
    MT --> PC[Piano stem/mix consensus, pedals · recognition]
    MT --> STR[String sustain consensus · recognition]
    SEP --> DK{Drum-kit evidence gate: 3-12 kHz kit onsets >= 32 · recognition}
    MT --> DK
  end

  subgraph Attribution["Instrument attribution · instrument-sections-1"]
    STR --> SW{Strings: one ensemble OR <= 3 sections per song}
    MT --> LOW[Low-evidence isolated classes fold into a same-channel or unison host, else pending]
  end

  PC --> PR[Piano: finger gates under pedal, Ped./* marks · multiscore-rhythm-8]
  SW --> SR[Bowed parts: one staff, <= 2 voices, chords · multiscore-rhythm-8]
  DK -->|kit present| DR[Percussion part]
  DK -->|no kit| WH[Withheld drum events kept in audit only]
  SS --> PRJ[Multipart project]
  BS --> PRJ
  PR --> PRJ
  SR --> PRJ
  LOW --> PRJ
  DR --> PRJ
  PRJ --> ENG[Engraving: arpeggio lines aligned to their own chord · layout]
  PRJ --> AUD[Playback: opening samples first, idle device released; pedal resonance]
  PRJ --> MAN[pipeline-manifest.json: stages, versions, fingerprint]
  PRJ --> EV["score_eval (eval only)"]
```

## Supporting infrastructure (landed on `codex/coro-v5`)

| Piece | Purpose |
|---|---|
| `server/analysis_lock.py` | Machine-wide lock so parallel checkouts never run heavy models at once |
| `CORO_BACKEND_PORT` / `CORO_FRONTEND_PORT`, `scripts/link-local-assets.sh` | One formal Coro per worktree, own `data/`, shared runtimes |
| `server/pipeline_manifest.py`, `/api/projects/{id}/pipeline` | What actually ran, per stage, with code and component versions |
| `server/score_eval.py` | Evaluation-only comparison with a private human reference, per section, with an error taxonomy |

## Error taxonomy, Kong Er v4 (development song, not blind)

From `score_eval` over reference bars 1–70. Each note is counted once, in this
priority: exact > merged re-attack > onset shift > octave > wrong pitch > missed.

| Part | exact | merged re-attack | onset shift | octave | wrong pitch | missed | extra | split |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Lead v3 | 172 | 29 | 101 | 0 | 3 | 7 | 82 | 21 |
| Lead v4 | 239 | 15 | 47 | 0 | 3 | 8 | 46 | 5 |
| Piano | 672 | 1 | 140 | 75 | 71 | 113 | 166 | 12 |
| Strings | 77 | 2 | 75 | 7 | 28 | 23 | 361 | 25 |

What this suggests about which layer to work on:

- **Lead:** remaining errors are mostly onset shifts (notation inference) and
  merged re-attacks (recognition). Pitch is rarely wrong.
- **Piano:** onset shifts and extras/missed notes dominate. Octave and
  wrong-pitch errors are also substantial. That points to recognition
  limits in the mix, not only notation.
- **Strings:** 361 extras against 212 reference notes. The model proposes far
  more string notes than the hand score writes. Some may be real
  doublings the arranger omitted. Do not treat them as errors without
  listening.

## Piano v5 result (Kong Er, development song)

| Bars 1–70 | v4 | v5 |
|---|---:|---:|
| exact / ref (unchanged recognition) | 672/1072 | 672/1072 |
| duration agree | 396 | 450 |
| arpeggio marks | 197 | 93 |
| max voices per staff-bar | 5 | 2 |
| sustained bass covered | 16/33 | 16/33 |

v5.1 (PR #5) adds a pedal-aware inner hold. Kong Er duration agreement is 444,
dotted notes 133, frame F .591. It fires on only 35 notes, because the detected
pedals are short and fragmented. The low-octave audit was right on 2 of 4 promotions,
so it records candidates and does not change the score.

Open trade-off: the inner left-hand voice is written to the next attack. On the Fragile
holdout, reference duration agreement drops 1211 → 1139. Frame agreement with ByteDance
activations (reference-free) is F .615 → .609 and low-register recall .805 → .743.
10 of the 17 uncovered long bass notes are missing or octave-displaced in recognition.

## Vocal v5 status (branch codex/vocal-reattack-align)

Offline candidates (each fixed before scoring, development song only):

| Candidate | Layer | 1–70 exact / F / dotted | Decision |
|---|---|---|---|
| v4 | — | 239 / .73 / 23 | baseline |
| A: replace events with GAME align | recognition | 154 / .39 / 38 | rejected |
| B: align same-pitch splits | recognition | 229 / .64 / 42 | rejected, too many false splits |
| C: B + consonant/onset gate | recognition | 229 / .67 / 30 | rejected |
| D: text-free SOFA edges, self-calibrated | recognition | 239 / .73 / 22 | no gain |
| Step 3: scoop keeps same-pitch re-attack | notation inference | 227 / .68 / 29 | rejected in one pre-registered run |

What ships: GAME align output and text-free syllable edges saved as raw evidence
only (the score is unchanged), plus a fix for SOFA revision checks on release-tarball
installs, which broke uploads that supplied an LRC. Bare Whisper ASR stays an
offline tool: its timestamps are phrase-level drafts, not note boundaries.

## Review discipline

- Any run that reads a reference score is logged, one line per run, in the
  branch's private REVIEW.md, with its purpose.
- A rule is written down before its numbers are seen. It is accepted or
  abandoned in one run per song, with no retuning.
- Fragile's MIDI is Bobby's a cappella arrangement, not a piano or band
  transcription. Use it as a vocal-line holdout only. For piano holdout checks,
  use reference-free invariants and frame agreement with model activations.

## Next candidates (not started)

Ranked by the research report (`evidence/research-20261109/REPORT.md`, private):

- Strings: frame continuity with hysteresis and a cross-window active-note state.
- Score IR + MusicXML, with independent engraving.
- Confidence-driven local review with undo.
- MuScriptor real-mix recognition experiment. Its weights are CC BY-NC, so it
  is research only.

### 印刷乐队谱的乐器归轨与回放

在「导入乐谱 → 识谱引擎」选 Audiveris 可以处理带文本层的矢量乐队谱。鼓组与有音高乐器可在同一份 MusicXML 中共存。阿卡贝拉谱继承的源录音信息只描述输入；编配版本由编配设置与实际声部决定。

```mermaid
flowchart TD
    PDF[矢量 PDF] --> RAW[Audiveris 原始识谱与分页谱表几何]
    PDF --> LABEL[读取谱表左侧的印刷乐器名]
    RAW --> MATCH[逐系统对应乐器名与物理谱表]
    LABEL --> MATCH
    MATCH --> BOOK[在工程副本中重建声部并导出 MusicXML]
    RAW --> CHECK{逐小节核对原有音符的音高、起拍、时值}
    BOOK --> CHECK
    CHECK -->|一致| KIT[核对 GM 鼓件编号及已有鼓事件]
    CHECK -->|不一致或缺少证据| ORIGINAL[保留原始转写]
    PDF --> CROSS[鼓谱上方叉形音头的印刷坐标]
    CROSS --> KIT
    KIT -->|同一谱行与唯一识谱拍位| HAT[补记推断的闭镲起音]
    KIT -->|其余| SCORE[导入总谱]
    HAT --> SCORE
    ORIGINAL --> SCORE
    SCORE --> PLAY[按乐器音色播放，鼓组走鼓件渲染]
```

同一系统出现多个同名乐器时，轨道序号表示可见谱表从上到下的顺序。跨系统隐藏谱表时，演奏者身份仍需复核。叉形音头用作闭镲的依据限于五线鼓谱的常用位置；开闭镲、同形吊镲、非标准鼓谱和引擎漏掉的整行需要对原谱校订。原始导出、归轨副本及匹配统计保存在本地任务目录。拍号与小节线仍来自识谱引擎。

在 Solo + SATB 的律动编配中，「女高随合唱入拍」可单独启用。候选先找和声换位时 Alto、Tenor、Bass 的真实起音，再判断附近的女高能否共用该起音。延续共同音要检查主唱与内声部的音程、和弦、歌词和换气。通往集体强拍的短上行或下行保留自己的节奏。试听时固定 Solo、Alto、Tenor、Bass、和声、速度和音色，先比较总混音，再单听女高。若进拍更整齐却遮住主唱、破坏回应或难以呼吸，保留原版。
