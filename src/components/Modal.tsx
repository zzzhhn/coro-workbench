import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from '@phosphor-icons/react';

function isBackdropPoint(dialog: HTMLDialogElement, x: number, y: number) {
  const { left, right, top, bottom } = dialog.getBoundingClientRect();
  return x < left || x > right || y < top || y > bottom;
}

export default function Modal({
  title,
  eyebrow,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  eyebrow?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const outsidePress = useRef(false);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      const hadFocus = dialog.contains(document.activeElement);
      dialog.close();
      if (hadFocus && document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? 'modal-wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        outsidePress.current = event.button === 0 && event.target === event.currentTarget &&
          isBackdropPoint(event.currentTarget, event.clientX, event.clientY);
      }}
      onPointerCancel={() => { outsidePress.current = false; }}
      onClick={(event) => {
        const pressedOutside = outsidePress.current;
        outsidePress.current = false;
        if (pressedOutside && event.target === event.currentTarget &&
          isBackdropPoint(event.currentTarget, event.clientX, event.clientY)) onClose();
      }}
    >
      <div className="modal-head">
        <div>
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h2 id={titleId}>{title}</h2>
        </div>
        <button type="button" className="icon-button" aria-label="关闭对话框" onClick={onClose}>
          <X size={21} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
