import React, { useEffect, useId, useRef, useState } from 'react';

interface RegisterMenuProps {
  label: string;
  trigger: React.ReactNode;
  children: React.ReactNode;
  variant?: 'filter' | 'create';
}

/** A disclosure for ordinary buttons and form fields, in their natural tab order. */
export function RegisterMenu({ label, trigger, variant, children }: RegisterMenuProps) {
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
    <div className="register-menu" ref={root} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }}>
      <button type="button" ref={button} className={`register-tool ${variant === 'create' ? 'btn-primary' : ''}`}
        aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      <div id={id} className={`register-panel ${variant === 'filter' ? 'register-filter-panel' : ''}`}
        hidden={!open} onClick={event => {
          if ((event.target as Element).closest('button')) close();
        }}>
        {children}
      </div>
    </div>
  );
}
