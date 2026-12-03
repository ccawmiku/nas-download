import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X as Close } from "lucide-react";

export type ConfirmSpec = {
  title: string;
  description: string;
  primaryLabel: string;
  onPrimary: () => void | Promise<void>;
  secondaryLabel?: string;
  onSecondary?: () => void | Promise<void>;
  cancelLabel?: string;
};
export function Modal({
  id,
  label,
  className,
  onDismiss,
  dismissOnBackdrop = false,
  children,
}: {
  id?: string;
  label: string;
  className: string;
  onDismiss: () => void;
  dismissOnBackdrop?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      id={id}
      className={`modal-panel ${className}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onClick={dismissOnBackdrop ? (event) => {
        if (event.target !== event.currentTarget) return;
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right ||
            event.clientY < top || event.clientY > bottom) onDismiss();
      } : undefined}
    >
      {children}
    </dialog>
  );
}
export function ConfirmDialog({
  spec,
  onClose,
}: {
  spec: ConfirmSpec | null;
  onClose: () => void;
}) {
  if (!spec) return null;
  return (
    <Modal className="dialog" label={spec.title} onDismiss={onClose}>
      <div className="drawer-heading">
        <h2>{spec.title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭确认弹窗"
          onClick={onClose}
        >
          <Close size={20} />
        </button>
      </div>
      <div className="notice warning">{spec.description}</div>
      <div className="button-group" style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button type="button" data-initial-focus onClick={onClose}>
          {spec.cancelLabel || "取消"}
        </button>
        {spec.secondaryLabel && spec.onSecondary && (
          <button
            type="button"
            onClick={async () => {
              const fn = spec.onSecondary!;
              onClose();
              await fn();
            }}
          >
            {spec.secondaryLabel}
          </button>
        )}
        <button
          type="button"
          className="primary"
          onClick={async () => {
            const fn = spec.onPrimary;
            onClose();
            await fn();
          }}
        >
          {spec.primaryLabel}
        </button>
      </div>
    </Modal>
  );
}
