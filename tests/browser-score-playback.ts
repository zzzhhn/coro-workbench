import { createElement, type ComponentProps, type ComponentType } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type ScoreView from '../src/components/ScoreView';
import { createDemoProject } from '../src/lib/demo';
import type { NoteEvent } from '../src/lib/types';
import type { MeasureRange } from '../src/lib/scoreWindow';

type ViewState = {
  beat: number;
  playing: boolean;
  measureRange?: MeasureRange;
  version: 'original' | 'arrangement';
};

declare global {
  interface Window {
    setFixturePlayback: (state: Partial<ViewState>) => void;
  }
}

export function createScorePlaybackFixture(measures: number) {
  const demo = createDemoProject();
  const parts = demo.parts.slice(0, 4).map((part) => ({
    ...part,
    clef: 'treble' as const,
    notes: Array.from({ length: measures * 8 }, (_, index): NoteEvent[] => {
      const start = index / 2;
      if (start > 15 && start < 17) return [];
      return [{
        id: `note-${index}`,
        start,
        duration: start === 15 ? 2 : 0.25,
        midi: 60 + (index % 5),
        velocity: 0.7,
      }];
    }).flat(),
  }));
  const original = { ...demo, measures, parts, chords: [], source: { kind: 'manual' as const, warnings: [] } };
  const arrangement = { ...original, id: 'arrangement-fixture', parts: parts.slice(1, 3) };
  return { original, arrangement };
}

export function mountScorePlayback(Score: ComponentType<ComponentProps<typeof ScoreView>>) {
  const measures = Number(new URLSearchParams(location.search).get('measures') ?? 80);
  const { original, arrangement } = createScorePlaybackFixture(measures);
  const root = createRoot(document.getElementById('score-host')!);
  let state: ViewState = { beat: 0, playing: false, version: 'original' };
  window.setFixturePlayback = (patch) => {
    state = { ...state, ...patch };
    flushSync(() => root.render(createElement(Score, {
      ...state,
      project: state.version === 'original' ? original : arrangement,
      zoom: 100,
      showConfidence: false,
      onSelect: () => {},
    })));
  };
  window.setFixturePlayback({});
}
