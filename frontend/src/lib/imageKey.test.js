import { describe, it, expect } from 'vitest';
import { imageKey, makeImageKeySet } from './imageKey';

describe('imageKey', () => {
  it('treats Unsplash sizes of the same photo as equal', () => {
    const regular = 'https://images.unsplash.com/photo-123-abc?ixid=x&w=1080&q=80';
    const small = 'https://images.unsplash.com/photo-123-abc?ixid=y&w=400';
    expect(imageKey(regular)).toBe(imageKey(small));
  });

  it('keeps different photos apart', () => {
    expect(imageKey('https://images.unsplash.com/photo-1')).not.toBe(imageKey('https://images.unsplash.com/photo-2'));
  });

  it('strips the query from local upload paths', () => {
    expect(imageKey('/uploads/library/upload-1.jpg?v=2')).toBe('/uploads/library/upload-1.jpg');
  });

  it('returns an empty string for empty input', () => {
    expect(imageKey(null)).toBe('');
    expect(imageKey('')).toBe('');
  });

  it('builds a set without empty keys', () => {
    const set = makeImageKeySet(['/uploads/a.jpg', null, '']);
    expect(set.has('/uploads/a.jpg')).toBe(true);
    expect(set.size).toBe(1);
  });
});
