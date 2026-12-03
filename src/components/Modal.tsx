import React, { useEffect, useRef } from 'react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  label: string;
  panelClassName?: string;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isFocusableTarget(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true';
}

function focusableWithin(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusableTarget);
}

// Return focus to whatever opened the dialog. The opener can be gone by the
// time the dialog closes — saving a catch re-renders the row that held the
// trigger — so fall back to the main region rather than dropping focus on
// <body>, where the next Tab restarts at the top of the page.
function restoreFocus(opener: HTMLElement | null) {
  if (opener && opener.isConnected) {
    opener.focus({ preventScroll: true });
    if (document.activeElement === opener) return;
  }
  const fallback = document.getElementById('main-content') ?? document.body;
  const hadTabIndex = fallback.hasAttribute('tabindex');
  if (!hadTabIndex) fallback.setAttribute('tabindex', '-1');
  fallback.focus({ preventScroll: true });
  if (!hadTabIndex) fallback.removeAttribute('tabindex');
}

// Shared dialog behaviour for every modal surface: Escape closes, the page
// behind is scroll-locked, focus starts inside the panel, Tab and Shift+Tab
// cycle inside it, and focus returns to the opener on close.
//
// The keydown listener is registered in the capture phase so the trap sees Tab
// before any input-level handler and Escape still reaches the dialog when the
// focus is inside a field.
export function useDialogA11y(open: boolean, onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    // Chrome scrolls the document element even with body overflow hidden, so
    // lock both; otherwise the page slides behind the dialog on a touch drag.
    const root = document.documentElement;
    const previousRootOverflow = root.style.overflow;
    const previousBodyOverflow = document.body.style.overflow;
    root.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = focusableWithin(panel);
      const active = document.activeElement as HTMLElement | null;
      if (items.length === 0) {
        e.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!active || !panel.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
        return;
      }
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    // The panel, not the first field, takes focus on open: focusing an input
    // would raise the on-screen keyboard on a phone before the user asked for it.
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      root.style.overflow = previousRootOverflow;
      document.body.style.overflow = previousBodyOverflow;
      document.removeEventListener('keydown', onKeyDown, true);
      restoreFocus(opener);
    };
  }, [open]);

  return panelRef;
}

// Shared modal shell.
//
// The overlay — not the panel — is the scroll container and it aligns to the
// top. A centred flex overlay clips the top of any panel taller than the
// viewport (a 360x640 phone, or one shrunk by the on-screen keyboard) and that
// clipped region cannot be scrolled to, which strands the close button and the
// action row. `items-start` + `my-auto` keeps short panels vertically centred
// while tall ones start on screen and scroll normally.
export function Modal({ open, onClose, label, panelClassName = '', children }: ModalProps) {
  const panelRef = useDialogA11y(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/80 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`my-auto w-full rounded-2xl border border-white/10 bg-slate-900 shadow-2xl outline-none ${panelClassName}`}
      >
        {children}
      </div>
    </div>
  );
}
