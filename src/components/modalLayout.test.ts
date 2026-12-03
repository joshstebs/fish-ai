import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Mobile dialog regressions (360x640 phones, and viewports shrunk by the
// on-screen keyboard).
//
// 1. A panel centred in a `fixed inset-0` flex overlay is clipped when it is
//    taller than the viewport: the panel top lands at a negative offset the
//    overlay cannot scroll to, so the close button and the action row become
//    unreachable. Dialogs therefore render through <Modal>, whose overlay is
//    the scroll container and aligns tall panels to the top.
// 2. Validation feedback rendered at the top of a panel is off-screen while the
//    user looks at the action row, so it is announced and scrolled into view.
// ---------------------------------------------------------------------------

const COMPONENTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const componentFiles = readdirSync(COMPONENTS_DIR)
  .filter((name) => name.endsWith('.tsx'))
  .map((name) => ({ name, source: readFileSync(path.join(COMPONENTS_DIR, name), 'utf8') }));
const modalSource = readFileSync(path.join(COMPONENTS_DIR, 'Modal.tsx'), 'utf8');

test('no component centres a full-screen overlay around an unscrollable panel', () => {
  const offenders: string[] = [];
  for (const { name, source } of componentFiles) {
    const overlays = source.match(/className="[^"]*fixed inset-0[^"]*"/g) ?? [];
    for (const overlay of overlays) {
      // `sm:items-center` is fine: phones get the bottom sheet, wide screens
      // have the height to centre a panel.
      const centred = /\sitems-center(?=[\s"])/.test(overlay) && /\sjustify-center(?=[\s"])/.test(overlay);
      if (centred && !/overflow-y-auto/.test(overlay)) offenders.push(`${name}: ${overlay}`);
    }
  }
  assert.deepEqual(offenders, [], `render dialogs through <Modal>; centred overlays clip tall panels:\n${offenders.join('\n')}`);
});

test('Modal overlay is the scroll container and aligns tall panels to the top', () => {
  assert.match(modalSource, /fixed inset-0/);
  assert.match(modalSource, /items-start/, 'a centred panel clips its own top when it overflows');
  assert.match(modalSource, /overflow-y-auto/, 'the overlay must scroll');
  assert.match(modalSource, /my-auto/, 'short panels stay vertically centred');
  assert.doesNotMatch(modalSource, /items-center/, 'a centred panel cannot be scrolled to its own top');
});

test('Modal dismisses on Escape and locks page scroll behind it', () => {
  assert.match(modalSource, /'Escape'/, 'Escape must close the dialog');
  assert.match(modalSource, /root\.style\.overflow = 'hidden'/, 'the document element must not scroll behind the dialog');
  assert.match(modalSource, /document\.body\.style\.overflow = 'hidden'/, 'the page behind the dialog must not scroll');
  assert.match(modalSource, /root\.style\.overflow = previousRootOverflow/, 'page scroll is restored on close');
});

test('Modal exposes dialog semantics so the dialog is announced', () => {
  assert.match(modalSource, /role="dialog"/);
  assert.match(modalSource, /aria-modal="true"/);
  assert.match(modalSource, /aria-label=\{label\}/);
});

test('quick log validation feedback is announced and scrolled into view', () => {
  const logbook = componentFiles.find((file) => file.name === 'CatchLogbookView.tsx');
  assert.ok(logbook, 'CatchLogbookView.tsx must exist');
  const messageBlock = logbook.source.slice(logbook.source.indexOf('{qSaveMsg && ('));
  assert.match(messageBlock.slice(0, 400), /role="alert"/, 'the message must be announced');
  assert.match(logbook.source, /qSaveMsgRef\.current\?\.scrollIntoView/, 'the message must be scrolled into view');
});
