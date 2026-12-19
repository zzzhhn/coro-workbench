import { expect, it } from 'vitest';
import { MIN_ZOOM, MAX_ZOOM, nextScoreZoom } from '../src/components/useScoreZoom';
import { connectMonitor } from '../src/lib/audio';
import { fitEngravingSystems } from '../src/lib/engraving';

it('fits the lyric guide in SVG units before measuring and exporting the system', () => {
  const attrs = new Map<string, string>();
  function lyric(textContent: string, x: number) {
    const props = new Map([['font-size', '16']]);
    return {
      textContent,
      getAttribute: (key: string) => props.get(key),
      hasAttribute: (key: string) => props.has(key),
      setAttribute: (key: string, value: string) => props.set(key, value),
      getBBox() {
        expect(Number(attrs.get('font-size'))).toBeCloseTo(13.12);
        return { x, y: 310, width: 25, height: 32 };
      },
    };
  }
  const words = [lyric('내nae', 10), lyric('가ga', 35)];
  const reading = {
    textContent: 'nae', parentElement: words[0],
    setAttribute: (key: string, value: string) => attrs.set(key, value),
  };
  const box = { x: 0, y: 300, width: 540, height: 220 };
  const svg = {
    querySelectorAll: (selector: string) => selector.includes('tspan') ? [reading] : words,
    viewBox: { baseVal: box }, style: {}, setAttribute() {},
    getBBox() {
      expect(Number(attrs.get('font-size'))).toBeCloseTo(13.12);
      expect(Number(attrs.get('dy'))).toBeCloseTo(16.27);
      return box;
    },
  };
  const systems = [svg as unknown as SVGSVGElement];
  fitEngravingSystems(systems);
  const moves = () => words.map((word) => word.getAttribute('transform'));
  const first = moves();
  expect(first[0]).toMatch(/^translate\(-/);
  expect(first[1]).toMatch(/^translate\(\d/);
  expect(attrs.has('transform')).toBe(false);
  fitEngravingSystems(systems);
  expect(moves()).toEqual(first);
});

it('zooms both ways through the previous 75% stop, clamps and resets', () => {
  const seen = [100];
  for (let j = 0; j < 6; j++) seen.push(nextScoreZoom(seen.at(-1)!, -1));
  expect(seen).toEqual([100, 90, 80, 75, 70, 60, 50]);
  expect(nextScoreZoom(MIN_ZOOM, -1)).toBe(50);
  expect(nextScoreZoom(MAX_ZOOM, 1)).toBe(150);
  expect(nextScoreZoom(50, 0)).toBe(100);
  for (let i = 1; i < seen.length; i++) expect(nextScoreZoom(seen[i], 1)).toBe(seen[i-1]);
});

it('boosts normal listening by another 20 percent while bounding hot digital peaks', () => {
  const gain = { gain: { value: 0 }, connect: () => {} };
  const shape = { curve: new Float32Array(), connect: () => {} };
  const node = { connect: () => {} } as unknown as AudioNode;
  const context = { createGain: () => gain, createWaveShaper: () => shape } as unknown as AudioContext;
  for (const previous of [1.2, 1]) {
    connectMonitor(context, node, node, previous);
    const read = (x: number) => shape.curve[Math.round((1 + x * gain.gain.value) * (shape.curve.length - 1) / 2)];
    expect(read(.25)).toBeCloseTo(.25 * previous * 1.2, 3);
    expect(read(-.25)).toBeCloseTo(-.25 * previous * 1.2, 3);
    expect(read(.5)/read(.25)).toBeCloseTo(2, 2);
    expect(read(1)).toBeLessThan(1);
    expect(read(1)).toBeGreaterThan(.95);
  }
});
