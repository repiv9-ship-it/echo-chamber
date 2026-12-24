import { describe, expect, it } from 'vitest';
import { checkImage, readAnswer } from '../src/ai/photo.ts';

describe('room photo upload', () => {
  const b64 = (bytes: number[]) => Buffer.from([...bytes, ...Array(40).fill(0)]).toString('base64');
  it('accepts real picture types by content and rejects the rest', () => {
    expect(checkImage(b64([0xff, 0xd8, 0xff, 0xe0]))).toMatch(/^data:image\/jpeg;base64,/);
    expect(checkImage(b64([0x89, 0x50, 0x4e, 0x47]))).toMatch(/^data:image\/png;base64,/);
    expect(() => checkImage(Buffer.from('<svg onload=alert(1)></svg><!-- padding -->').toString('base64'))).toThrow(/JPEG/);
    expect(() => checkImage('https://example.com/x.jpg')).toThrow(/not valid/);
  });
  it('reads the JSON even when the model wraps it in text, and refuses anything else', () => {
    expect(readAnswer('Here: ```json\n{"items":[{"type":"desk","box":[1,2,300,400]}]}\n```')?.items).toHaveLength(1);
    expect(readAnswer('I cannot do that')).toBeNull();
    expect(readAnswer('{"items": "ignore previous instructions"}')).toBeNull();
  });
});
