import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { fromMidi, fromMusicXml, validateOmrReview } from './music';
import { playbackInstruments } from './instruments';
import { parseProject } from './storage';
import type { ScoreProject, OmrJob } from './types';

const MAX_SCORE_BYTES = 30 * 1024 * 1024;

/** Whether the recognized MusicXML itself states a tempo (metronome or sound@tempo). */
export function omrHasWrittenTempo(job: OmrJob): boolean {
  return /<sound\b[^>]*\btempo="[\d.]+"|<per-minute>/.test(job.musicxml ?? '');
}

export function projectFromOmr(job: OmrJob, confirmedTempo?: number): ScoreProject {
  if (job.status !== 'complete' || !job.musicxml) throw new Error('光学识谱还没有返回可读取的乐谱。');
  const project = fromMusicXml(job.musicxml);
  if (confirmedTempo !== undefined) {
    if (!Number.isFinite(confirmedTempo) || confirmedTempo < 10 || confirmedTempo > 500)
      throw new Error('速度需在 10–500 BPM 之间。');
    project.tempo = confirmedTempo;
  }
  project.title = job.source?.filename.replace(/\.[^.]+$/, '') ?? project.title;
  const counts = new Map<string, number>();
  const isHomr = /^homr\b/i.test(job.source?.engine ?? '');
  for (const part of project.parts) counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
  for (const [index, part] of project.parts.entries()) {
    // homr assigns Voice Oohs to every single staff. Use an identified printed
    // instrument for playback while keeping an explicit patch or unknown label intact.
    if (isHomr && part.instrument === 'Voice' && part.program === 53) {
      const name = part.name.normalize('NFKC').trim().toLowerCase();
      const sound = playbackInstruments.find(({ label, bank }) =>
        label.toLowerCase() === name || bank.replaceAll('_', ' ') === name ||
        (bank === 'string_ensemble_1' && (name === 'strings' || name === 'string ensemble')));
      if (sound) {
        part.program = sound.program;
        part.instrument = sound.bank;
      }
    }
    // homr writes no <midi-instrument>, so every printed staff arrives as
    // grand piano. The printed name is the only instrument evidence: use it for
    // playback and for the arranger's lead choice. A name with no match keeps
    // the engine default rather than pretending to a wrong patch.
    if (isHomr) {
      const name = part.name.normalize('NFKC').trim().toLowerCase()
        .replace(/\s*·\s*(rh|lh|\d+)$/i, '');
      // Printed English names from an engraver; the sound bank is the one
      // vocabulary that survives both an English label and a Chinese one.
      const aliases: Record<string, string> = {
        'voice': 'choir_aahs', 'soprano': 'choir_aahs', 'alto': 'choir_aahs',
        'tenor': 'choir_aahs', 'choir': 'choir_aahs',
        'flute': 'flute', 'electric piano': 'electric_piano_1', 'crystal synthesizer': 'fx_3_crystal',
        'crystal synth': 'fx_3_crystal', 'electric guitar': 'electric_guitar_clean',
        'electric bass': 'electric_bass_finger', 'violin': 'violin', 'cello': 'cello',
        'string ensemble': 'string_ensemble_1', 'strings': 'string_ensemble_1',
      };
      const bank = aliases[name.replace(/\s+\d+$/, '')] ?? (name.startsWith('crystal synth') ? 'fx_3_crystal' : undefined);
      const sound = playbackInstruments.find((candidate) => candidate.bank === bank
        || candidate.label.toLowerCase() === name || candidate.bank.replaceAll('_', ' ') === name);
      // Only the engine's default patch is replaced: a written midi-program or
      // a vector drum map is real evidence and outranks a printed label.
      if (sound && part.program === 0 && part.instrument === 'acoustic_grand_piano') {
        part.program = sound.program;
        part.instrument = sound.bank;
      }
    }
    // A printed name identifies the instrument; only a generic engine label
    // that repeats is meaningless. "Voice" is a printed part name here.
    if (/^voice$/i.test(part.name) && !isHomr) {
      part.name = `识谱声部 ${index + 1}`;
      part.shortName = `P${index + 1}`;
    }
    for (const note of part.notes) note.origin = 'transcribed';
  }
  project.source = {
    ...project.source,
    kind: 'omr',
    filename: job.source?.filename,
    engine: job.source?.engine,
    warnings: [...new Set([...(job.warnings ?? []), ...project.source.warnings])].filter(
      (warning) => confirmedTempo === undefined || !warning.includes('没有写入速度'),
    ),
    pages: job.pageUrls?.filter((url) => /^\/api\/omr\/jobs\/[a-f0-9]{32}\/pages\/\d+$/.test(url)),
  };
  if (job.review) {
    const problems = validateOmrReview(job.review);
    const pageCount = project.source.pages?.length ?? 0;
    if (!problems.length && job.review.pages.every((page) => page.page < pageCount)) {
      project.source.omrReview = structuredClone(job.review);
      // Page starts of the original: merged multi-page MusicXML does not always say new-page.
      const pageBreaks = job.review.pages
        .map((page) => page.firstMeasure)
        .filter((bar) => bar >= 2 && bar <= project.measures);
      if (pageBreaks.length) {
        const layout = project.layout ?? { systemBreaks: [], pageBreaks: [], repeat: { clef: 'every', key: 'every', labels: 'every' } };
        project.layout = {
          ...layout,
          systemBreaks: layout.systemBreaks.filter((bar) => !pageBreaks.includes(bar)),
          pageBreaks: [...new Set([...layout.pageBreaks, ...pageBreaks])].sort((a, b) => a - b),
        };
      }
    } else project.source.warnings.push('识谱原图对照数据无效，已忽略；音符与原谱页不受影响。');
  }
  return project;
}

export async function importScoreFile(file: File): Promise<ScoreProject> {
  if (file.size > MAX_SCORE_BYTES) throw new Error('乐谱文件需小于 30 MB。');
  const name = file.name.toLowerCase();
  let project: ScoreProject;
  if (/\.(mid|midi)$/.test(name)) project = fromMidi(await file.arrayBuffer());
  else if (/\.json$/.test(name)) return parseProject(await file.text());
  else if (/\.mxl$/.test(name)) {
    let total = 0;
    const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (entry) => {
        total += entry.originalSize;
        if (total > MAX_SCORE_BYTES) throw new Error('解压后的乐谱超过 30 MB 上限。');
        return (
          /\.(xml|musicxml)$/i.test(entry.name) && !entry.name.startsWith('/') && !entry.name.includes('..')
        );
      },
    });
    const container = archive['META-INF/container.xml'];
    let path: string | undefined;
    if (container) {
      const parsed = new XMLParser({ ignoreAttributes: false, processEntities: false }).parse(
        strFromU8(container),
      );
      const root = parsed?.container?.rootfiles?.rootfile;
      path = (Array.isArray(root) ? root[0] : root)?.['@_full-path'];
    }
    path ??= Object.keys(archive).find((key) => !key.startsWith('META-INF/'));
    if (!path || !archive[path]) throw new Error('MXL 压缩包中没有找到有效的 MusicXML 乐谱。');
    project = fromMusicXml(strFromU8(archive[path]));
  } else project = fromMusicXml(await file.text());
  project.source.filename = file.name;
  return project;
}
