import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

interface MenuButtonProps {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  variant?: 'filter' | 'create';
}

/** A disclosure for ordinary buttons and form fields, in their natural tab order. */
export function MenuButton({ label, trigger, variant, children }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [open]);

  const close = () => {
    button.current?.focus();
    setOpen(false);
  };

  return (
    <div
      className="kt-menu"
      ref={root}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        ref={button}
        className={variant === 'create' ? 'kt-tool kt-btn--primary' : 'kt-tool'}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      <div
        id={id}
        className={`kt-menu-panel ${variant === 'filter' ? 'kt-menu-panel--filter' : ''}`}
        hidden={!open}
        onClick={(event) => {
          if ((event.target as Element).closest('button')) close();
        }}
      >
        {children}
      </div>
    </div>
  );
}
