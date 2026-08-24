import { afterAll, expect, test } from 'bun:test';

import { disposeHighlighter, FileDiff } from '../src';
import type { FileDiffMetadata } from '../src/types';
import { getSingularPatch } from '../src/utils/getSingularPatch';
import { installDom, wait } from './domHarness';

afterAll(async () => {
  await disposeHighlighter();
});

// A hunk with `contextLines` unchanged lines between two single-line changes,
// all under the file name "f". This is the shape that crashed: when a single
// FileDiff instance renders a succession of these for the same file, a
// name-only fallback cacheKey lets a stale worker highlight result (sized for
// an earlier diff) be reused for a newer, differently-sized diff, after which
// the renderer indexes past the end of the highlighted line arrays and throws.
function contextGapPatch(contextLines: number): string {
  const ctx = Array.from({ length: contextLines }, (_, i) => ` c${i}`).join(
    '\n'
  );
  const count = contextLines + 4;
  return `--- f\n+++ f\n@@ -1,${count} +1,${count} @@\n-a\n+A\n${ctx}\n-b\n+B\n`;
}

// Renders a diff through a fresh FileDiff and returns the cacheKey the
// component assigned to it. FileDiff.render mutates fileDiff.cacheKey in place
// when the host supplies none, so we can read it straight back off the object.
// We let the async highlight settle before tearing the instance down so a
// late worker completion cannot race the shared-highlighter disposal.
async function cacheKeyAfterRender(
  fileDiff: FileDiffMetadata
): Promise<string> {
  const { cleanup } = installDom();
  let instance: FileDiff<undefined> | undefined;
  try {
    const fileContainer = document.createElement('div');
    document.body.appendChild(fileContainer);
    instance = new FileDiff<undefined>({
      disableFileHeader: true,
      diffStyle: 'split',
    });
    instance.render({ fileDiff, fileContainer });
    const { cacheKey } = fileDiff;
    if (cacheKey == null) {
      throw new Error('expected FileDiff.render to assign a fallback cacheKey');
    }
    for (let attempt = 0; attempt < 80; attempt++) {
      if (fileContainer.shadowRoot?.querySelector('[data-line="1"]') != null) {
        break;
      }
      await wait(25);
    }
    return cacheKey;
  } finally {
    instance?.cleanUp();
    cleanup();
  }
}

test('different diffs of the same file get distinct fallback cache keys', async () => {
  const small = getSingularPatch(contextGapPatch(3));
  const large = getSingularPatch(contextGapPatch(20));
  expect(small.name).toBe(large.name); // same file name
  expect(await cacheKeyAfterRender(small)).not.toBe(
    await cacheKeyAfterRender(large)
  );
});

test('a one-line size change alone changes the fallback cache key', async () => {
  // Same leading/trailing content, one extra context line: the key must change
  // so the reused highlight arrays are never a length mismatch.
  const n = getSingularPatch(contextGapPatch(5));
  const nPlusOne = getSingularPatch(contextGapPatch(6));
  expect(await cacheKeyAfterRender(n)).not.toBe(
    await cacheKeyAfterRender(nPlusOne)
  );
});

test('identical content yields a stable fallback cache key', async () => {
  const a = getSingularPatch(contextGapPatch(8));
  const b = getSingularPatch(contextGapPatch(8));
  expect(await cacheKeyAfterRender(a)).toBe(await cacheKeyAfterRender(b));
});

test('the fallback cache key is prefixed with the file name', async () => {
  const diff = getSingularPatch(contextGapPatch(4));
  expect((await cacheKeyAfterRender(diff)).startsWith('f#')).toBe(true);
});
