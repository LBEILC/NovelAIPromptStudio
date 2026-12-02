import { expect, it } from 'vitest';
import { cellCenter, pointCell, readPoint, roundPoint, sentPoint } from './positions';

it('maps edges and grid boundaries to the corresponding cell centers', () => {
  expect(pointCell({ x: 0, y: 1 })).toBe('A5');
  expect(pointCell({ x: 0.31, y: 0.68 })).toBe('B4');
  expect(pointCell({ x: 0.2, y: 0.2 })).toBe('B2');
  expect(cellCenter('E1')).toEqual({ x: 0.9, y: 0.1 });
  expect(sentPoint('nai-diffusion-4-5-full', { x: 0, y: 1 })).toEqual({ x: 0.1, y: 0.9 });
  expect(sentPoint('nai-diffusion-4-5-full', { x: 0.237, y: 0.684 })).toEqual({ x: 0.3, y: 0.7 });
});

it('retains free coordinates and rounds points placed on the board', () => {
  expect(sentPoint('nai-diffusion-5-full', { x: 0.19, y: 0.99 })).toEqual({ x: 0.19, y: 0.99 });
  expect(roundPoint({ x: 0.2374999, y: -1 })).toEqual({ x: 0.237, y: 0 });
});

it('reads old cells and finite normalized points at their original precision', () => {
  expect(readPoint('B4')).toEqual({ x: 0.3, y: 0.7 });
  expect(readPoint({ x: 0.2371, y: 0.6842 })).toEqual({ x: 0.2371, y: 0.6842 });
  for (const value of ['F9', null, { x: 1.2, y: 0 }, { x: 0, y: NaN }, { x: Infinity, y: 1 }])
    expect(readPoint(value)).toBeNull();
});
