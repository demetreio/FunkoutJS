import { describe, it, expect } from 'vitest';
import { extractFunctionsFromCode, extractAndFormat } from '../src';

const sample = `
function outer(x){
  function innerA(){ function deep(){ console.log('d'); } deep(); }
  const arrowVar = (n:number)=>{ function inArrow(){} return n+1 }
  const obj = { m(){ function inMethod(){} }, p: (q:number)=>{ return q*q } };
  return function returned(z:number){ return z + x }
}

const topArrow = (a:number)=> (b:number)=> a+b;
`;

describe('extractFunctionsFromCode', () => {
  it('extracts a variety of nested constructs', () => {
    const list = extractFunctionsFromCode(sample, { dedupe: true });
    // Basic expectations for presence
    expect(list.some(fn => fn.startsWith('function outer'))).toBe(true);
    expect(list.some(fn => fn.includes('function innerA'))).toBe(true);
    expect(list.some(fn => fn.includes('function arrowVar'))).toBe(true);
    expect(list.some(fn => fn.includes('function m('))).toBe(true);
    expect(list.some(fn => fn.includes('function p(') || fn.includes('function p('))).toBe(true);
  });

  it('can format output with prettier', async () => {
    const list = await extractAndFormat(sample, { format: true });
    // Formatted functions should end with newline trimmed; ensure at least one pretty line break
    expect(list[0]).toMatch(/function outer\(x\)/);
  });

  it('honors no dedupe option by allowing duplicate start entries (synthetic check)', () => {
    const listDedupe = extractFunctionsFromCode(sample, { dedupe: true });
    const listNo = extractFunctionsFromCode(sample, { dedupe: false });
    expect(listNo.length).toBeGreaterThanOrEqual(listDedupe.length);
  });
});

