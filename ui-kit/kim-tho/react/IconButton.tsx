import { forwardRef, type ButtonHTMLAttributes } from 'react';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  round?: boolean;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, round, size, loading, children, className, type = 'button', disabled, ...props },
  ref,
) {
  const classes = ['kt-icon', round && 'kt-icon--round', size && 'kt-btn--' + size, className];
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      aria-label={label}
      className={classes.filter(Boolean).join(' ')}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']}
    >
      {loading ? null : children}
    </button>
  );
});
