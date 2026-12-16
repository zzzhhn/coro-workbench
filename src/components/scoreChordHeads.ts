import type { AbcElemPitch } from 'abcjs';

export function tagChordHeads(glyph: SVGElement, pitches: AbcElemPitch[] | undefined, noteIds: string[]) {
  if (noteIds.length < 2) return;
  const frets = [...glyph.querySelectorAll<SVGElement>('[data-tab-fret]')];
  if (frets.length === noteIds.length) {
    frets.forEach((fret, index) => { fret.dataset.chordNoteId = noteIds[index]; });
    return;
  }
  // abcjs numbers main heads by sorted pitch. Grace heads have no chord position.
  pitches?.forEach((pitch, index) => {
    const { coroNoteId } = pitch as AbcElemPitch & { coroNoteId?: string };
    const head = glyph.querySelector<SVGElement>(`.abcjs-notehead.abcjs-chord-pos-${index + 1}`);
    if (head && coroNoteId) head.dataset.chordNoteId = coroNoteId;
  });
}

export function chordHeadSelector(noteId: string) {
  return `[data-chord-note-id="${CSS.escape(noteId)}"]`;
}

export function markSelectedChordTone(glyph: SVGElement, noteId?: string) {
  let selectedTone = false;
  for (const head of glyph.querySelectorAll<SVGElement>('[data-chord-note-id]')) {
    const active = head.dataset.chordNoteId === noteId;
    head.classList.toggle('selected-chord-tone', active);
    selectedTone ||= active;
  }
  glyph.classList.toggle('selected-chord', selectedTone);
}
